# src/scheduler.py
import asyncio
import hashlib
import random
import re
from collections.abc import Callable
from datetime import date, datetime
from datetime import time as dtime

import aiohttp
from pydantic import BaseModel, Field, ValidationError

from .api import BiliApi, BiliApiError, HeartbeatSession, HeartbeatSignUnavailable
from .config import _TASK_MODES, Settings
from .log import logger
from .state_cache import load_state, save_state

MEDAL_MAX_LEVEL = 120
_TASK_PROGRESS = re.compile(r"(\d+)\s*/\s*(\d+)")
# 任务面板仅路由这三类，投喂类不做
ROUTED_TASKS = ("sendDanmu", "like", "watchLive")
# 手动全量刷新时逐房间拉取任务面板的间隔，避免短时间大量请求触发风控
PANEL_FETCH_CD = 0.5


class TaskProgress(BaseModel):
    done: bool = False
    got: int = 0
    limit: int = 0


class RoomState(BaseModel):
    room_id: int
    anchor_id: int
    nick: str = ""
    medal_level: int = 0
    today_feed: int = 0
    intimacy: int = 0
    next_intimacy: int = 0
    reach_free_limit: bool = False
    # 0 未知 / 1 直播中 / 2 轮播中，与 getInfoByRoom 的 live_status 取值一致
    live_status: int = 0
    # 当日已成功上报过点赞，每天每个房间只执行一次，跨天重置状态表时自动清空
    like_reported: bool = False
    tasks: dict[str, TaskProgress] = Field(default_factory=dict)
    # 任务面板是否已在当日拉取过；启动时不再逐房间预拉，执行前按需补齐
    panel_checked: bool = False
    day: str = ""


class AccountState:
    # 单账号状态表：panel 建档、任务面板回填、每日重置与节流过滤

    def __init__(self, name: str = ""):
        self.name = name
        self.rooms: dict[int, RoomState] = {}

    def reset_if_new_day(self) -> None:
        today = date.today().isoformat()
        if self.rooms and all(r.day != today for r in list(self.rooms.values())[:1]):
            logger.info(f"[{self.name}] 跨天重置状态表")
            self.rooms.clear()

    def apply_panel_medal(self, medal: dict) -> None:
        # panel 条目建档与开播状态更新，字段按实际响应容错提取
        room_id = medal.get("room_info", {}).get("room_id", 0)
        anchor = medal.get("anchor_info", {})
        info = medal.get("medal", {})
        if not room_id:
            return
        state = self.rooms.get(room_id)
        if not state:
            state = RoomState(room_id=room_id, anchor_id=info.get("target_id", 0))
            self.rooms[room_id] = state
        state.nick = anchor.get("nick_name", state.nick)
        state.medal_level = info.get("level", state.medal_level)
        state.today_feed = info.get("today_feed", state.today_feed)
        state.intimacy = info.get("intimacy", state.intimacy)
        state.next_intimacy = info.get("next_intimacy", state.next_intimacy)
        # panel 条目可能在 room_info 或 anchor_info 携带开播字段，缺失时由批量接口补齐
        for source in (medal.get("room_info") or {}, anchor):
            found = False
            for key in ("live_status", "liveStatus", "is_alive_room", "is_alive"):
                if key in source:
                    # bool 是 int 子类，直接取整即可覆盖 True/False 的情形
                    state.live_status = int(source[key])
                    found = True
                    break
            if found:
                break
        state.day = date.today().isoformat()

    def apply_task_panel(self, room_id: int, panel: dict) -> None:
        # GetActivatedMedalInfo 回填任务进度与免费亲密度上限标志
        state = self.rooms.get(room_id)
        if not state:
            return
        state.intimacy = panel.get("intimacy", state.intimacy)
        state.next_intimacy = panel.get("next_intimacy", state.next_intimacy)
        state.reach_free_limit = bool(panel.get("reach_free_intimacy_limit", False))
        for task in panel.get("task_info") or []:
            jump_type = task.get("jump_type", "")
            if jump_type not in ROUTED_TASKS:
                continue
            progress = TaskProgress(done=bool(task.get("is_done")))
            matched = _TASK_PROGRESS.search(task.get("sub_title") or "")
            if matched:
                progress.got, progress.limit = (
                    int(matched.group(1)),
                    int(matched.group(2)),
                )
            state.tasks[jump_type] = progress
        state.panel_checked = True
        state.day = date.today().isoformat()

    def pending_rooms(self, settings) -> list[RoomState]:
        # 节流过滤：满级、免费亲密度已满、阈值达标、名单与全完成均剔除
        result = []
        for state in self.rooms.values():
            if state.medal_level >= MEDAL_MAX_LEVEL:
                continue
            if state.reach_free_limit:
                continue
            if (
                settings.min_intimacy_threshold
                and state.today_feed >= settings.min_intimacy_threshold
            ):
                continue
            if settings.whitelist and state.anchor_id not in settings.whitelist:
                continue
            if state.anchor_id in settings.blacklist:
                continue
            # 未拉取过面板的房间先视为待做，执行前再按需补齐进度
            if state.panel_checked and not any(
                not p.done for p in state.tasks.values()
            ):
                continue
            result.append(state)
        return result

    def pending_count(self, jump_type: str) -> int:
        # 单任务类型的未完成房间数，供路由统计
        return sum(
            1
            for s in self.rooms.values()
            if s.tasks.get(jump_type) and not s.tasks[jump_type].done
        )


# 弹幕内容用 emoji 表情，不携带文字避免风控
DANMAKU_POOL = ["[鼓掌]", "[打call]", "[么么哒]", "[妙啊]", "[星星眼]"]
# 每个开播房间每天只上报一次，单次 click_time=300，与 test_like.py 一致
LIKE_TOTAL = 1


class AccountWorker:
    # 单账号执行体：固定流程建表、任务执行与观看会话维护

    def __init__(
        self,
        name: str,
        access_key: str,
        session: aiohttp.ClientSession,
        settings: Settings,
        *,
        uid: int = 0,
        overrides: dict | None = None,
        enabled: bool = True,
    ):
        self.access_key = access_key
        self.global_settings = settings
        self.overrides = dict(overrides or {})
        self.settings = self._merged_settings()
        self.enabled = enabled
        self.api = BiliApi(access_key, session)
        self.state = AccountState(name)
        self.uid = uid
        self.watch_tasks: dict[int, asyncio.Task] = {}
        self.like_tasks: dict[int, asyncio.Task] = {}
        # 状态变更回调由调度器注入，用于把状态表落盘
        self.on_change: Callable[[], None] | None = None
        # 启动时是否已从本地缓存恢复状态表
        self.restored = False

    def _merged_settings(self) -> Settings:
        return Settings(**{**self.global_settings.model_dump(), **self.overrides})

    def refresh_settings(self) -> None:
        # 全局设置或账号级覆盖变更后重建该账号的有效配置
        self.settings = self._merged_settings()

    def restore_cache(self, entry: dict | None) -> bool:
        # 同一天的缓存直接恢复状态表与账号信息，启动时跳过登录验证与建表请求
        if not entry:
            return False
        self.uid = int(entry.get("uid") or 0)
        self.state.name = entry.get("name") or self.state.name
        for item in entry.get("rooms") or []:
            try:
                room = RoomState(**item)
            except (ValidationError, TypeError):
                continue
            # 开播状态不缓存，恢复后一律由接口重新拉取，避免沿用已过期的缓存值
            room.live_status = 0
            self.state.rooms[room.room_id] = room
        self.restored = bool(self.state.rooms)
        return self.restored

    def _touch(self) -> None:
        # 状态表有变更时通知调度器落盘
        if self.on_change:
            self.on_change()

    async def bootstrap(self) -> None:
        # 固定流程：登录验证 → panel 建档 → 任务面板执行前按需拉取；已有当日缓存只跳过登录验证与建表，开播状态仍实时拉取
        if self.restored:
            logger.info(
                f"[{self.state.name}] 已从本地缓存恢复 {len(self.state.rooms)} 个牌子，仅刷新开播状态"
            )
            await self._refresh_live_status()
            return
        mine = await self.api.login_verify()
        self.uid = int(mine.get("mid") or self.uid or 0)
        self.state.name = mine.get("name") or self.state.name
        await self._fill_all_tasks()
        pending = self.state.pending_rooms(self.settings)
        logger.info(
            f"[{self.state.name}] 建表完成：{len(self.state.rooms)} 个牌子，待做 {len(pending)} 个房间，"
            "任务面板将在执行前按需拉取"
        )

    async def _fill_all_tasks(self) -> None:
        # 全量建档：首启与跨天重置后使用，只拉牌子列表与开播状态，不再逐房间预拉任务面板
        async for medal in self.api.get_fans_medals():
            self.state.apply_panel_medal(medal)
        await self._refresh_live_status()
        self._touch()

    async def _fetch_task_panel(self, room: RoomState) -> bool:
        # 拉取任务面板并回填进度，失败只记录不抛出，返回是否成功
        try:
            panel = await self.api.get_activated_medal_info(
                room.room_id, room.anchor_id
            )
        except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
            logger.warning(
                f"[{self.state.name}] 任务面板查询失败 room={room.room_id}: {e}"
            )
            return False
        self.state.apply_task_panel(room.room_id, panel)
        self._touch()
        return True

    async def ensure_panel(self, room: RoomState) -> bool:
        # 启动后不逐房间预拉面板，首次执行前补拉一次；拉取失败则本轮跳过该房间
        if room.panel_checked:
            return True
        return await self._fetch_task_panel(room)

    async def _refresh_live_status(self) -> None:
        # 开播状态以批量接口为准，panel 条目里经常没有该字段
        by_anchor: dict[int, list[RoomState]] = {}
        for room in self.state.rooms.values():
            if room.anchor_id:
                by_anchor.setdefault(room.anchor_id, []).append(room)
        uids = list(by_anchor)
        for start in range(0, len(uids), 30):
            chunk = uids[start : start + 30]
            try:
                data = await self.api.get_room_status_by_uids(chunk)
            except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
                logger.warning(f"[{self.state.name}] 开播状态查询失败: {e}")
                continue
            items = data.values() if isinstance(data, dict) else data
            for item in items or []:
                if not isinstance(item, dict):
                    continue
                try:
                    uid = int(item.get("uid", 0))
                    live_status = int(item.get("live_status", 0))
                except (TypeError, ValueError):
                    continue
                for room in by_anchor.get(uid, []):
                    room.live_status = live_status
        await self._apply_following_live(by_anchor)

    async def _apply_following_live(
        self, by_anchor: dict[int, list[RoomState]]
    ) -> None:
        # App 关注页开播列表只含已关注且在播的主播，作为批量接口的补充，只上调不降级
        try:
            items = await self.api.get_my_following_live()
        except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
            logger.warning(f"[{self.state.name}] 关注开播列表查询失败: {e}")
            return
        count = 0
        for item in items or []:
            if not isinstance(item, dict) or not item.get("is_living"):
                continue
            try:
                uid = int(item.get("uid", 0))
            except (TypeError, ValueError):
                continue
            for room in by_anchor.get(uid, []):
                room.live_status = 1
                count += 1
        if count:
            logger.info(f"[{self.state.name}] 关注开播列表命中 {count} 个粉丝牌房间")

    async def refresh(
        self, room_id: int | None = None, *, panels: bool = False
    ) -> None:
        # 刷新即上一轮的复检：panel 更新开播与亲密度；指定房间或手动全量刷新时才回填任务面板
        self.state.reset_if_new_day()
        if not self.state.rooms:
            await self._fill_all_tasks()
            return
        async for medal in self.api.get_fans_medals():
            self.state.apply_panel_medal(medal)
        await self._refresh_live_status()
        self._touch()
        if room_id is not None:
            room = self.state.rooms.get(room_id)
            if room:
                await self._fetch_task_panel(room)
            return
        if panels:
            # 手动全量刷新时逐房间回填任务面板，请求之间留出间隔避免触发风控
            for room in list(self.state.rooms.values()):
                await self._fetch_task_panel(room)
                await asyncio.sleep(PANEL_FETCH_CD)

    async def run_danmaku(self, room_id: int | None = None, *, manual: bool = False) -> None:
        # 弹幕任务：未开播的待做房间发满单轮条数，间隔 danmaku_cd，可按房间单独执行
        # 开播状态只约束自动调度，手动执行用户点名即发送
        if self.settings.danmaku_count == 0:
            return
        targets = [
            r
            for r in self.state.pending_rooms(self.settings)
            if (room_id is None or r.room_id == room_id)
            and (manual or r.live_status != 1)
            and (
                not r.panel_checked
                or not r.tasks.get("sendDanmu", TaskProgress(done=True)).done
            )
        ]
        if not targets:
            return
        logger.info(f"[{self.state.name}] 弹幕任务开始：{len(targets)} 个房间")
        for room in targets:
            if not await self.ensure_panel(room):
                continue
            progress = room.tasks.get("sendDanmu")
            if progress is None or progress.done:
                continue
            sent = 0
            for _ in range(
                min(self.settings.danmaku_count, max(progress.limit - progress.got, 0))
            ):
                try:
                    await self.api.send_danmaku(
                        room.room_id, random.choice(DANMAKU_POOL)
                    )
                except BiliApiError as e:
                    logger.warning(
                        f"[{self.state.name}] 弹幕发送失败 room={room.room_id}: {e}"
                    )
                    break
                sent += 1
                await asyncio.sleep(self.settings.danmaku_cd)
            # 发送后本地累加进度，下一轮弹幕时刻按剩余条数补发，避免重复发送
            progress.got = min(progress.limit, progress.got + sent)
            if progress.got >= progress.limit:
                progress.done = True
            self._touch()

    def start_like(self, room_id: int | None = None, *, manual: bool = False) -> None:
        # 点赞后台任务：开播中的待做房间每天上报一次，按房间跟踪；like_cd=-1 表示关闭
        # 开播状态只约束自动调度，手动执行用户点名即上报
        if self.settings.like_cd == -1:
            return
        started = 0
        for room in self.state.pending_rooms(self.settings):
            if room_id is not None and room.room_id != room_id:
                continue
            progress = room.tasks.get("like")
            if (
                (not manual and room.live_status != 1)
                or room.like_reported
                or (room.panel_checked and (progress is None or progress.done))
            ):
                continue
            existed = self.like_tasks.get(room.room_id)
            if existed and not existed.done():
                continue
            self.like_tasks[room.room_id] = asyncio.create_task(
                self._like_room(room, manual=manual)
            )
            started += 1
        if started:
            logger.info(
                f"[{self.state.name}] 点赞任务开始：{started} 个房间各 {LIKE_TOTAL} 次"
            )

    async def _like_room(self, room: RoomState, *, manual: bool = False) -> None:
        # 执行前补拉面板，自动调度下已下播或已完成的房间直接退出
        if not await self.ensure_panel(room):
            return
        progress = room.tasks.get("like")
        if (not manual and room.live_status != 1) or progress is None or progress.done:
            return
        for _ in range(LIKE_TOTAL):
            try:
                await self.api.like_interact_v3(room.room_id, room.anchor_id, self.uid)
            except BiliApiError as e:
                logger.warning(f"[{self.state.name}] 点赞失败 room={room.room_id}: {e}")
                return
            await asyncio.sleep(self.settings.like_cd)
        room.like_reported = True
        # 点赞完成后复检面板，失败则按已完成记录，避免同日重复上报
        if not await self._fetch_task_panel(room):
            progress.done = True
            progress.got = progress.limit
            self._touch()

    def ensure_watch(self, room_id: int | None = None, *, manual: bool = False) -> None:
        # 开播中的待做房间补建心跳会话；已建或已完成跳过，可按房间单独执行
        # 触发模式与开播状态只约束自动调度，手动执行不受限制，未开播会话在循环内自行退出
        for room in self.state.pending_rooms(self.settings):
            if room_id is not None and room.room_id != room_id:
                continue
            progress = room.tasks.get("watchLive")
            if (not manual and room.live_status != 1) or (
                room.panel_checked and (progress is None or progress.done)
            ):
                continue
            existed = self.watch_tasks.get(room.room_id)
            if existed and not existed.done():
                continue
            self.watch_tasks[room.room_id] = asyncio.create_task(self._watch_loop(room))

    def stop(self) -> None:
        # 账号移除时取消全部后台任务
        for task in self.watch_tasks.values():
            task.cancel()
        self.watch_tasks.clear()
        for task in self.like_tasks.values():
            task.cancel()
        self.like_tasks.clear()

    async def _watch_loop(self, room: RoomState) -> None:
        # 会话内每 60s 一包；下播、完成、风控码即终止
        # 建会话前补拉面板，已完成的房间不再建立心跳
        if not await self.ensure_panel(room):
            return
        progress = room.tasks.get("watchLive")
        if progress is None or progress.done:
            return
        try:
            detail = await self.api.get_info_by_room(room.room_id)
        except BiliApiError as e:
            logger.warning(
                f"[{self.state.name}] 房间详情获取失败 room={room.room_id}: {e}"
            )
            return
        info = detail.get("room_info", {})
        session = HeartbeatSession(
            room.room_id,
            room.anchor_id,
            info.get("parent_area_id", 6),
            info.get("area_id", 283),
            info.get("up_session", ""),
            buvid=self.api.buvid,
        )
        try:
            await self.api.mobile_entry(session)
        except (BiliApiError, HeartbeatSignUnavailable) as e:
            logger.warning(
                f"[{self.state.name}] 心跳入口包失败 room={room.room_id}: {e}"
            )
            return
        logger.info(
            f"[{self.state.name}] 观看会话建立 room={room.room_id} "
            f"interval={session.heartbeat_interval}"
        )
        while True:
            await asyncio.sleep(self.settings.watchinglive_cd)
            state = self.state.rooms.get(room.room_id)
            if state is None or state.live_status != 1:
                break
            # 每轮心跳后复检面板进度，完成即退出
            await self._fetch_task_panel(state)
            progress = state.tasks.get("watchLive")
            if progress is not None and progress.done:
                break
            try:
                await self.api.mobile_heart_beat(session)
            except HeartbeatSignUnavailable:
                break
            except BiliApiError as e:
                if e.code in (1012001, 1012002, 1012003):
                    # 101200x 为服务端终止会话的业务码（如 1012002 时间戳校验失败），非风控
                    logger.warning(
                        f"[{self.state.name}] 心跳终止 room={room.room_id}: {e}"
                    )
                    break
                raise


class Scheduler:
    # interval 轮询驱动，按各任务模式分发：scheduled 命中时刻、auto 每轮、manual 不触发

    def __init__(self, settings: Settings):
        self.settings = settings
        self.workers: list[AccountWorker] = []
        self.http_session: aiohttp.ClientSession | None = None
        self._rounding = False
        # 定时任务当日已触发的标记，按任务名分组，跨天自动清理
        self._fired: dict[str, set[str]] = {}
        self._cache = load_state()

    def add_account(
        self,
        name: str,
        access_key: str,
        session: aiohttp.ClientSession,
        *,
        uid: int = 0,
        overrides: dict | None = None,
        enabled: bool = True,
    ) -> AccountWorker:
        worker = AccountWorker(
            name,
            access_key,
            session,
            self.settings,
            uid=uid,
            overrides=overrides,
            enabled=enabled,
        )
        worker.restore_cache(self._cache.get(self._cache_key(access_key)))
        worker.on_change = self.save_state
        self.workers.append(worker)
        return worker

    @staticmethod
    def _cache_key(access_key: str) -> str:
        # 缓存以 access_key 的摘要为键，文件中不保存凭证本身
        return hashlib.sha256(access_key.encode()).hexdigest()[:16]

    def save_state(self) -> None:
        # 状态表落盘，同一天内重启直接恢复，避免启动时重复请求
        save_state(
            {
                self._cache_key(worker.access_key): {
                    "uid": worker.uid,
                    "name": worker.state.name,
                    "rooms": [
                        room.model_dump() for room in worker.state.rooms.values()
                    ],
                }
                for worker in self.workers
            }
        )

    def refresh_settings(self) -> None:
        # 全局配置变更后同步到各账号，账号级覆盖继续生效
        for worker in self.workers:
            worker.refresh_settings()

    async def bootstrap_all(self) -> None:
        for worker in self.workers:
            try:
                await worker.bootstrap()
            except (BiliApiError, TimeoutError, aiohttp.ClientError, ValueError) as e:
                # 建表失败只记录不中断启动，后续轮询会重新拉取
                logger.error(f"[{worker.state.name}] 建表失败: {e}")

    def _due_scheduled(self, task: str, now: datetime) -> bool:
        # 命中当日未触发的时刻返回 True；标记在 _run_round 真正启动后才写入，跳过的 tick 下次仍会命中
        today = now.date().isoformat()
        fired = self._fired.setdefault(task, set())
        self._fired[task] = {k for k in fired if k.startswith(today)}
        for t in self.settings.task_times(task):
            hour, minute = (int(x) for x in t.split(":"))
            if (
                now >= datetime.combine(now.date(), dtime(hour, minute))
                and f"{today} {t}" not in self._fired[task]
            ):
                return True
        return False

    def triggered_tasks(self, now: datetime) -> set[str]:
        # auto 每轮触发；scheduled 命中时刻触发；manual 不触发
        tasks: set[str] = set()
        for task in _TASK_MODES:
            mode = self.settings.task_mode(task)
            if mode == "auto" or mode == "scheduled" and self._due_scheduled(task, now):
                tasks.add(task)
        return tasks

    async def run_tasks_now(
        self,
        task: str = "all",
        account: str | None = None,
        room_id: int | None = None,
        *,
        manual: bool = False,
    ) -> None:
        # 手动执行：按任务类型/账号/房间过滤，先刷新状态再路由执行
        # manual 仅由操作列单行执行携带以跳过开播状态路由，顶部按账号触发仍按自动逻辑
        self._rounding = True
        try:
            for worker in self.workers:
                if account is not None and worker.state.name != account:
                    continue
                if room_id is not None and room_id not in worker.state.rooms:
                    continue
                if not worker.enabled:
                    logger.info(f"[{worker.state.name}] 账号已停用，忽略手动任务")
                    continue
                try:
                    await worker.refresh(room_id=room_id)
                    if task in ("all", "like"):
                        worker.start_like(room_id=room_id, manual=manual)
                    if task in ("all", "watch"):
                        worker.ensure_watch(room_id=room_id, manual=manual)
                    if task in ("all", "danmaku"):
                        await worker.run_danmaku(room_id=room_id, manual=manual)
                except BiliApiError as e:
                    logger.error(f"[{worker.state.name}] 手动任务失败: {e}")
            scope = f"{task}/{account or '全部账号'}/{room_id or '全部房间'}"
            logger.info(f"手动任务完成：{scope}")
        finally:
            self._rounding = False

    async def refresh_now(
        self,
        account: str | None = None,
        room_id: int | None = None,
    ) -> None:
        # 手动刷新：按账号/房间过滤，只更新开播状态、亲密度与任务面板，不执行任务
        self._rounding = True
        try:
            for worker in self.workers:
                if account is not None and worker.state.name != account:
                    continue
                if room_id is not None and room_id not in worker.state.rooms:
                    continue
                if not worker.enabled:
                    logger.info(f"[{worker.state.name}] 账号已停用，忽略手动刷新")
                    continue
                try:
                    await worker.refresh(room_id=room_id, panels=True)
                except BiliApiError as e:
                    logger.error(f"[{worker.state.name}] 手动刷新失败: {e}")
            scope = f"{account or '全部账号'}/{room_id or '全部房间'}"
            logger.info(f"手动刷新完成：{scope}")
        finally:
            self._rounding = False

    async def run_forever(self) -> None:
        while True:
            await asyncio.sleep(self.settings.interval)
            tasks = self.triggered_tasks(datetime.now())
            # 上一轮未结束时跳过本 tick，定时任务的触发标记尚未写入，下次仍会命中
            if tasks and not self._rounding:
                await self._run_round(tasks)

    async def _run_round(self, tasks: set[str]) -> None:
        # 一轮：刷新（复检）→ 按本 tick 触发的任务集合路由执行
        self._rounding = True
        try:
            today = date.today().isoformat()
            for task in tasks:
                if self.settings.task_mode(task) == "scheduled":
                    for t in self.settings.task_times(task):
                        self._fired.setdefault(task, set()).add(f"{today} {t}")
            for worker in self.workers:
                if not worker.enabled:
                    continue
                try:
                    await worker.refresh()
                    if "danmaku" in tasks:
                        await worker.run_danmaku()
                    if "like" in tasks:
                        worker.start_like()
                    if "watch" in tasks:
                        worker.ensure_watch()
                except BiliApiError as e:
                    logger.error(f"[{worker.state.name}] 本轮失败: {e}")
            logger.info(f"一轮调度完成：{', '.join(sorted(tasks))}")
        finally:
            self._rounding = False
