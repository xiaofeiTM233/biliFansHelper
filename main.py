# main.py
import asyncio
import json
import os
from contextlib import asynccontextmanager
from typing import Literal

import aiohttp
from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, WebSocket
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, ValidationError
from starlette.websockets import WebSocketDisconnect

from src.api import BiliApi, BiliApiError
from src.auth import require_token, token_matches
from src.config import ACCOUNT_OVERRIDE_FIELDS, Settings, load_settings, save_settings
from src.cors import OriginAccessMiddleware, websocket_origin_allowed
from src.events import bus
from src.log import SERVICE_TAG, get_recent_logs, logger, setup_logging
from src.paths import BASE_DIR, RESOURCE_DIR
from src.scheduler import AccountWorker, Scheduler

setup_logging()

STORE_PATH = BASE_DIR / "store.json"
PANEL_DIR = RESOURCE_DIR / "panel" / "out"


def load_accounts() -> list[dict]:
    if not STORE_PATH.exists():
        return []
    accounts = json.loads(STORE_PATH.read_text(encoding="utf-8")).get("accounts", [])
    for account in accounts:
        account.setdefault("uid", 0)
        account.setdefault("name", "")
        account.setdefault("enabled", True)
        account.setdefault("overrides", {})
    return accounts


def save_accounts(accounts: list[dict]) -> None:
    STORE_PATH.write_text(
        json.dumps({"accounts": accounts}, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )


def mask_key(access_key: str) -> str:
    if len(access_key) > 8:
        return f"{access_key[:4]}****{access_key[-4:]}"
    return "****"


def ensure_http_session() -> aiohttp.ClientSession:
    if scheduler.http_session is None or scheduler.http_session.closed:
        scheduler.http_session = aiohttp.ClientSession()
    return scheduler.http_session


async def verify_access_key(access_key: str) -> dict:
    # 调用 B 站账号信息接口校验 access_key，并取回 uid 与昵称
    api = BiliApi(access_key, ensure_http_session())
    try:
        mine = await api.login_verify()
    except BiliApiError as e:
        raise HTTPException(status_code=400, detail=f"access_key 不可用：{e}") from e
    except (TimeoutError, aiohttp.ClientError) as e:
        raise HTTPException(
            status_code=502, detail=f"校验 access_key 请求失败：{e}"
        ) from e
    uid = int(mine.get("mid") or 0)
    name = str(mine.get("name") or mine.get("uname") or "")
    if not uid:
        raise HTTPException(status_code=400, detail="access_key 校验未返回用户信息")
    return {"uid": uid, "name": name, "access_key": access_key}


def find_worker(account: dict) -> AccountWorker | None:
    uid = int(account.get("uid") or 0)
    access_key = account.get("access_key", "")
    for worker in scheduler.workers:
        if uid and worker.uid == uid:
            return worker
        if worker.access_key == access_key:
            return worker
    return None


def account_public(account: dict) -> dict:
    worker = find_worker(account)
    return {
        "uid": int(account.get("uid") or 0),
        "name": account.get("name", ""),
        "access_key": mask_key(account.get("access_key", "")),
        "enabled": bool(account.get("enabled", True)),
        "overrides": account.get("overrides") or {},
        "rooms": len(worker.state.rooms) if worker else 0,
    }


class TaskRunRequest(BaseModel):
    task: Literal["all", "danmaku", "like", "watch"] = "all"
    account: str | None = None
    # 为空表示账号下全部房间；顶部勾选后传入选中的房间，操作列单行执行只传一个
    room_ids: list[int] = Field(default_factory=list)
    # 仅操作列单行执行携带，跳过开播状态路由；顶部触发仍走自动逻辑
    manual: bool = False


class RoomRefreshRequest(BaseModel):
    account: str | None = None
    # 为空表示账号下全部房间
    room_ids: list[int] = Field(default_factory=list)


scheduler = Scheduler(load_settings())


@asynccontextmanager
async def lifespan(app: FastAPI):
    # 启动即走固定流程建表，然后进入定时主循环；会话挂在调度器供动态加账号复用
    scheduler.http_session = aiohttp.ClientSession()
    pairs: list[tuple[dict, AccountWorker]] = []
    for account in load_accounts():
        worker = scheduler.add_account(
            account.get("name", ""),
            account["access_key"],
            scheduler.http_session,
            uid=int(account.get("uid") or 0),
            overrides=account.get("overrides") or {},
            enabled=bool(account.get("enabled", True)),
        )
        pairs.append((account, worker))
    await scheduler.bootstrap_all()
    changed = False
    for account, worker in pairs:
        if worker.uid and int(account.get("uid") or 0) != worker.uid:
            account["uid"] = worker.uid
            changed = True
        if worker.state.name and account.get("name") != worker.state.name:
            account["name"] = worker.state.name
            changed = True
    if changed:
        save_accounts([account for account, _ in pairs])
    runner = asyncio.create_task(scheduler.run_forever())
    flusher = asyncio.create_task(scheduler.state_flush_loop())
    rollover = asyncio.create_task(scheduler.day_rollover_loop())
    yield
    runner.cancel()
    flusher.cancel()
    rollover.cancel()
    # 退出前把内存里尚未落盘的状态表写出，否则最近一个周期的进度会丢
    scheduler.flush_state()
    for worker in scheduler.workers:
        worker.stop()
    await scheduler.http_session.close()


app = FastAPI(title="BiliFansHelper", lifespan=lifespan)
# 允许来源在设置页随时可改，中间件每次请求读取运行时配置而非启动参数
app.add_middleware(OriginAccessMiddleware)
app.state.settings = scheduler.settings
# 全部接口统一经过令牌校验；静态页面不在此路由组内，未鉴权时登录表单才能加载
api_router = APIRouter(prefix="/api", dependencies=[Depends(require_token)])


@api_router.get("/auth/verify")
async def verify_auth(request: Request) -> dict:
    # 面板登录时用它校验令牌；能执行到这里说明令牌已通过或服务端未启用鉴权
    return {"auth_enabled": bool(request.app.state.settings.access_token)}


@api_router.get("/medals")
async def get_medals() -> list[dict]:
    # 各账号牌子列表与任务状态
    return [
        {
            "account": worker.state.name,
            "rooms": [room.model_dump() for room in worker.state.rooms.values()],
        }
        for worker in scheduler.workers
        if worker.enabled
    ]


@api_router.get("/status")
async def get_status() -> list[dict]:
    # 各账号本轮统计
    return [
        {
            "account": worker.state.name,
            "rooms": len(worker.state.rooms),
            "pending": len(worker.state.pending_rooms(worker.settings)),
            "pending_danmaku": worker.state.pending_count("sendDanmu"),
            "pending_like": worker.state.pending_count("like"),
            "pending_watch": worker.state.pending_count("watchLive"),
            "live": sum(
                1 for room in worker.state.rooms.values() if room.live_status == 1
            ),
            "watching": sum(
                1 for task in worker.watch_tasks.values() if not task.done()
            ),
            # 正在观看的房间与排队数，用于核对同一时刻只保持一个观看会话
            "watching_room": (
                worker.watch_current.nick or str(worker.watch_current.room_id)
                if worker.watch_current
                else ""
            ),
            "watch_queue": len(worker.watch_queue),
            # 当日由本工具执行完成的次数，弹幕附带发送条数
            "danmaku_done": worker.state.stats.danmaku_done,
            "danmaku_sent": worker.state.stats.danmaku_sent,
            "like_done": worker.state.stats.like_done,
            "watch_done": worker.state.stats.watch_done,
        }
        for worker in scheduler.workers
        if worker.enabled
    ]


@api_router.post("/tasks/run")
async def run_tasks(payload: TaskRunRequest | None = None) -> dict:
    # 手动触发：默认全量一轮，可按任务类型、账号、房间单独执行
    req = payload or TaskRunRequest()
    asyncio.create_task(
        scheduler.run_tasks_now(req.task, req.account, req.room_ids, manual=req.manual)
    )
    return {"started": True}


@api_router.post("/rooms/refresh")
async def refresh_rooms(payload: RoomRefreshRequest | None = None) -> dict:
    # 手动刷新任务状态：等待刷新完成再返回，前端随即拉取最新数据
    req = payload or RoomRefreshRequest()
    await scheduler.refresh_now(req.account, req.room_ids)
    return {"refreshed": True}


@api_router.get("/settings")
async def get_settings() -> dict:
    return scheduler.settings.model_dump()


@api_router.put("/settings")
async def update_settings(patch: dict) -> dict:
    # 部分字段更新：先按合并后的完整配置校验，通过后再逐项赋值，失败时不留下半更新状态
    unknown = [key for key in patch if key not in Settings.model_fields]
    if unknown:
        raise HTTPException(status_code=400, detail=f"未知配置项: {', '.join(unknown)}")
    try:
        merged = Settings(**{**scheduler.settings.model_dump(), **patch})
    except ValidationError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    # 清空类取值最后赋值，文字池与表情区间互相依赖时中间状态仍满足至少配置一项
    for key in sorted(patch, key=lambda k: not patch[k]):
        setattr(scheduler.settings, key, getattr(merged, key))
    save_settings(scheduler.settings)
    scheduler.refresh_settings()
    bus.publish("state")
    return scheduler.settings.model_dump()


@api_router.get("/accounts")
async def get_accounts() -> list[dict]:
    return [account_public(account) for account in load_accounts()]


@api_router.post("/accounts/test")
async def test_access_key(payload: dict) -> dict:
    access_key = str(payload.get("access_key", "")).strip()
    if not access_key:
        raise HTTPException(status_code=400, detail="access_key 必填")
    info = await verify_access_key(access_key)
    return {"ok": True, "uid": info["uid"], "name": info["name"]}


@api_router.post("/accounts")
async def add_account(payload: dict) -> dict:
    access_key = str(payload.get("access_key", "")).strip()
    if not access_key:
        raise HTTPException(status_code=400, detail="access_key 必填")
    info = await verify_access_key(access_key)
    accounts = load_accounts()
    if any(
        account.get("access_key") == access_key
        or (account.get("uid") and int(account.get("uid")) == info["uid"])
        for account in accounts
    ):
        raise HTTPException(status_code=400, detail="账号已存在")
    account = {
        "uid": info["uid"],
        "name": info["name"],
        "access_key": access_key,
        "enabled": True,
        "overrides": {},
    }
    accounts.append(account)
    save_accounts(accounts)

    # 昵称与 uid 由账号信息接口获取，建表流程放后台
    worker = scheduler.add_account(
        account["name"],
        access_key,
        ensure_http_session(),
        uid=account["uid"],
    )
    asyncio.create_task(bootstrap_in_background(worker))
    return account_public(account)


async def bootstrap_in_background(worker: AccountWorker) -> None:
    # 新增账号的建表在后台执行，失败只记日志不影响已返回的接口
    try:
        await worker.bootstrap()
    except (BiliApiError, aiohttp.ClientError, TimeoutError) as e:
        logger.error(f"{worker.account_tag} 建表失败: {e}")


@api_router.patch("/accounts/{uid}")
async def update_account(uid: int, payload: dict) -> dict:
    accounts = load_accounts()
    account = next(
        (item for item in accounts if int(item.get("uid") or 0) == uid), None
    )
    if account is None:
        raise HTTPException(status_code=404, detail=f"账号不存在: {uid}")
    if "enabled" in payload:
        account["enabled"] = bool(payload["enabled"])
    if "overrides" in payload:
        overrides = payload["overrides"] or {}
        if not isinstance(overrides, dict):
            raise HTTPException(status_code=400, detail="overrides 必须为对象")
        unknown = [key for key in overrides if key not in ACCOUNT_OVERRIDE_FIELDS]
        if unknown:
            raise HTTPException(
                status_code=400,
                detail=f"不支持按账号覆盖的配置项: {', '.join(unknown)}",
            )
        try:
            Settings(**{**scheduler.settings.model_dump(), **overrides})
        except ValidationError as e:
            raise HTTPException(status_code=422, detail=str(e)) from e
        account["overrides"] = overrides
    save_accounts(accounts)

    worker = find_worker(account)
    if worker:
        if "enabled" in payload:
            worker.enabled = bool(account.get("enabled", True))
            if not worker.enabled:
                worker.stop()
        if "overrides" in payload:
            worker.overrides = dict(account.get("overrides") or {})
            worker.refresh_settings()
    bus.publish("state")
    return account_public(account)


@api_router.post("/accounts/{uid}/test")
async def test_account(uid: int) -> dict:
    accounts = load_accounts()
    account = next(
        (item for item in accounts if int(item.get("uid") or 0) == uid), None
    )
    if account is None:
        raise HTTPException(status_code=404, detail=f"账号不存在: {uid}")
    info = await verify_access_key(account["access_key"])
    changed = False
    if info["name"] and account.get("name") != info["name"]:
        account["name"] = info["name"]
        changed = True
    if int(account.get("uid") or 0) != info["uid"]:
        account["uid"] = info["uid"]
        changed = True
    if changed:
        save_accounts(accounts)
    worker = find_worker(account)
    if worker:
        if info["name"]:
            worker.state.name = info["name"]
        worker.uid = info["uid"]
    return {"ok": True, "uid": info["uid"], "name": info["name"]}


@api_router.delete("/accounts/{uid}")
async def remove_account(uid: int) -> dict:
    accounts = load_accounts()
    target = next((item for item in accounts if int(item.get("uid") or 0) == uid), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"账号不存在: {uid}")
    save_accounts([item for item in accounts if item is not target])
    worker = find_worker(target)
    if worker:
        worker.stop()
        scheduler.workers.remove(worker)
        scheduler.mark_dirty()
    return {"removed": uid}


@api_router.get("/logs")
async def get_logs(n: int = 200) -> list[dict]:
    return get_recent_logs(n)


# WS 单独成组：浏览器端无法给 WebSocket 自定义 Authorization 头，令牌改走查询参数，因此不挂 require_token 依赖
ws_router = APIRouter(prefix="/api")


@ws_router.websocket("/ws")
async def websocket_endpoint(websocket: WebSocket) -> None:
    settings = websocket.app.state.settings
    headers = websocket.headers
    if not websocket_origin_allowed(
        headers.get("origin"), headers.get("host"), settings.allow_origins
    ):
        await websocket.close(code=4403)
        return
    if settings.access_token and not token_matches(
        websocket.query_params.get("token"), settings.access_token
    ):
        await websocket.close(code=4401)
        return
    await websocket.accept()
    queue = bus.subscribe()
    try:
        # 连接即推一条快照让面板全量拉取，补齐断线期间错过的变更，之后只按事件增量刷新
        await websocket.send_json({"type": "snapshot"})
        # 本端点从不调用 receive，客户端断开后 uvicorn 不会静默吞掉后续 send，而是让 send 抛 WebSocketDisconnect，据此退出并释放订阅
        while True:
            await websocket.send_json(await queue.get())
    except WebSocketDisconnect:
        pass
    finally:
        bus.unsubscribe(queue)


app.include_router(api_router)
app.include_router(ws_router)


if PANEL_DIR.exists():
    # Next 静态导出为 settings.html 而非 settings/index.html，需显式路由
    @app.get("/settings", include_in_schema=False)
    async def settings_page() -> FileResponse:
        return FileResponse(PANEL_DIR / "settings.html")

    @app.get("/logs", include_in_schema=False)
    async def logs_page() -> FileResponse:
        return FileResponse(PANEL_DIR / "logs.html")

    @app.get("/tasks", include_in_schema=False)
    async def tasks_page() -> FileResponse:
        return FileResponse(PANEL_DIR / "tasks.html")

    app.mount("/", StaticFiles(directory=str(PANEL_DIR), html=True), name="panel")


if __name__ == "__main__":
    import sys

    import uvicorn
    from uvicorn.config import STARTUP_FAILURE

    class FanServer(uvicorn.Server):
        # 端口绑定成功后才记录，绑定失败时 uvicorn 已报错退出，不会误报启动完成
        async def startup(self, sockets=None) -> None:
            await super().startup(sockets=sockets)
            logger.info(
                f"{SERVICE_TAG} HTTP 正式启动完成，监听 http://{self.config.host}:{self.config.port}"
            )

    # 默认只监听回环地址，避免接口暴露到局域网；需要对外提供服务时用环境变量覆盖
    # 面板在实时推送不可用时退回轮询，访问日志会刷屏，因此关闭访问日志
    # uvicorn 日志已由 src/log.py 接管，跳过其自带的日志配置，否则会再挂上控制台处理器
    config = uvicorn.Config(
        app,
        host=os.environ.get("FANS_MEDAL_HOST", "127.0.0.1"),
        port=5700,
        access_log=False,
        log_config=None,
    )
    server = FanServer(config)
    # uvicorn.run() 无法替换 Server 子类，这里复刻其单进程分支：捕获 Ctrl+C 并在启动失败时以非零码退出
    try:
        server.run()
    except KeyboardInterrupt:
        pass
    if not server.started:
        sys.exit(STARTUP_FAILURE)
