# main.py
import asyncio
import json
from contextlib import asynccontextmanager
from typing import Literal

import aiohttp
from fastapi import FastAPI, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ValidationError

from src.config import Settings, load_settings, save_settings
from src.log import get_recent_logs, setup_logging
from src.paths import BASE_DIR, RESOURCE_DIR
from src.scheduler import AccountWorker, Scheduler

setup_logging()

STORE_PATH = BASE_DIR / "store.json"
PANEL_DIR = RESOURCE_DIR / "panel" / "out"


def load_accounts() -> list[dict]:
    if not STORE_PATH.exists():
        return []
    return json.loads(STORE_PATH.read_text(encoding="utf-8")).get("accounts", [])


def save_accounts(accounts: list[dict]) -> None:
    STORE_PATH.write_text(
        json.dumps({"accounts": accounts}, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def mask_key(access_key: str) -> str:
    if len(access_key) > 8:
        return f"{access_key[:4]}****{access_key[-4:]}"
    return "****"


class TaskRunRequest(BaseModel):
    task: Literal["all", "danmaku", "like", "watch"] = "all"
    account: str | None = None
    room_id: int | None = None


scheduler = Scheduler(load_settings())


@asynccontextmanager
async def lifespan(app: FastAPI):
    # 启动即走固定流程建表，然后进入定时主循环；会话挂在调度器供动态加账号复用
    scheduler.http_session = aiohttp.ClientSession()
    for account in load_accounts():
        scheduler.add_account(account["name"], account["access_key"], scheduler.http_session)
    await scheduler.bootstrap_all()
    runner = asyncio.create_task(scheduler.run_forever())
    yield
    runner.cancel()
    for worker in scheduler.workers:
        worker.stop()
    await scheduler.http_session.close()


app = FastAPI(title="fans-medal", lifespan=lifespan)


@app.get("/api/medals")
async def get_medals() -> list[dict]:
    # 各账号牌子列表与任务状态
    return [
        {
            "account": worker.state.name,
            "rooms": [room.model_dump() for room in worker.state.rooms.values()],
        }
        for worker in scheduler.workers
    ]


@app.get("/api/status")
async def get_status() -> list[dict]:
    # 各账号本轮统计
    return [
        {
            "account": worker.state.name,
            "rooms": len(worker.state.rooms),
            "pending": len(worker.state.pending_rooms(scheduler.settings)),
            "pending_danmaku": worker.state.pending_count("sendDanmu"),
            "pending_like": worker.state.pending_count("like"),
            "pending_watch": worker.state.pending_count("watchLive"),
            "live": sum(1 for room in worker.state.rooms.values() if room.live_status == 1),
            "watching": sum(1 for task in worker.watch_tasks.values() if not task.done()),
        }
        for worker in scheduler.workers
    ]


@app.post("/api/tasks/run")
async def run_tasks(payload: TaskRunRequest | None = None) -> dict:
    # 手动触发：默认全量一轮，可按任务类型、账号、房间单独执行
    req = payload or TaskRunRequest()
    asyncio.create_task(scheduler.run_tasks_now(req.task, req.account, req.room_id))
    return {"started": True}


@app.get("/api/settings")
async def get_settings() -> dict:
    return scheduler.settings.model_dump()


@app.put("/api/settings")
async def update_settings(patch: dict) -> dict:
    # 部分字段更新，赋值即触发 pydantic 校验
    try:
        for key, value in patch.items():
            if key not in Settings.model_fields:
                raise HTTPException(status_code=400, detail=f"未知配置项: {key}")
            setattr(scheduler.settings, key, value)
    except ValidationError as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    save_settings(scheduler.settings)
    return scheduler.settings.model_dump()


@app.get("/api/accounts")
async def get_accounts() -> list[dict]:
    return [
        {"name": account["name"], "access_key": mask_key(account["access_key"])}
        for account in load_accounts()
    ]


@app.post("/api/accounts")
async def add_account(payload: dict) -> dict:
    name = str(payload.get("name", "")).strip()
    access_key = str(payload.get("access_key", "")).strip()
    if not name or not access_key:
        raise HTTPException(status_code=400, detail="name 与 access_key 必填")
    accounts = load_accounts()
    if any(account["name"] == name for account in accounts):
        raise HTTPException(status_code=400, detail=f"账号已存在: {name}")
    accounts.append({"name": name, "access_key": access_key})
    save_accounts(accounts)

    # 复用调度器当前 http 会话建 worker，建表放后台
    worker = AccountWorker(name, access_key, scheduler.http_session, scheduler.settings)
    scheduler.workers.append(worker)
    asyncio.create_task(worker.bootstrap())
    return {"name": name, "access_key": mask_key(access_key)}


@app.delete("/api/accounts/{name}")
async def remove_account(name: str) -> dict:
    accounts = load_accounts()
    rest = [account for account in accounts if account["name"] != name]
    if len(rest) == len(accounts):
        raise HTTPException(status_code=404, detail=f"账号不存在: {name}")
    save_accounts(rest)
    for worker in list(scheduler.workers):
        if worker.state.name == name:
            worker.stop()
            scheduler.workers.remove(worker)
    return {"removed": name}


@app.get("/api/logs")
async def get_logs(n: int = 200) -> list[dict]:
    return get_recent_logs(n)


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
    import uvicorn

    uvicorn.run(app, host="0.0.0.0", port=5700)
