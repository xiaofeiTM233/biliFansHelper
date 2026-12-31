# src/scheduler.py
import asyncio
import hashlib
import random
import re
from collections import deque
from collections.abc import Callable
from datetime import date, datetime, timedelta
from datetime import time as dtime
from typing import NamedTuple

import aiohttp
from pydantic import BaseModel, Field, ValidationError

from .api import (
    BiliApi,
    BiliApiError,
    Danmaku,
    HeartbeatSession,
    HeartbeatSignUnavailable,
)
from .config import _TASK_MODES, Settings
from .log import logger
from .state_cache import load_state, save_state

MEDAL_MAX_LEVEL = 120
_TASK_PROGRESS = re.compile(r"(\d+)\s*/\s*(\d+)")
# 任务面板仅路由这三类，投喂类不做
ROUTED_TASKS = ("sendDanmu", "like", "watchLive")
# 日志里任务类型的名称
TASK_LABELS = {"sendDanmu": "弹幕", "like": "点赞", "watchLive": "观看"}
# 调度日志里任务类型的名称，键为调度层使用的任务名
TASK_NAMES = {"danmaku": "弹幕任务", "like": "点赞任务", "watch": "观看任务"}


def _scope_text(rooms: set[int] | None) -> str:
    # 调度日志里的调用范围：不带房间为全部房间，否则列出房间号
    if not rooms:
        return "全部房间"
    return "房间 " + "、".join(str(r) for r in sorted(rooms))


# 手动全量刷新时逐房间拉取任务面板的间隔，避免短时间大量请求触发风控
PANEL_FETCH_CD = 0.5
# 状态表只在内存里变更，每隔该秒数统一回写一次，避免并发任务同一秒内触发几十次写文件
STATE_FLUSH_INTERVAL = 60


class TaskProgress(BaseModel):
    done: bool = False
    got: int = 0
    limit: int = 0


class MedalState(BaseModel):
    # 跨天保留的牌子状态：点亮与储值不随每日重置清空，任务面板回填后更新并写入缓存
    is_lighted: bool = True
    light_source: int = 0
    free_intimacy: int = 0
    reach_free_limit: bool = False


class DailyStats(BaseModel):
    # 当日由本工具执行完成的次数，跨天清零，同日随缓存落盘以便重启后沿用
    day: str = ""
    danmaku_sent: int = 0
    danmaku_done: int = 0
    like_done: int = 0
    watch_done: int = 0


def _describe_progress(progress: TaskProgress | None) -> str:
    # 任务进度文案：已完成直接标注，否则给出面板上的 已完成/上限
    if progress is None:
        return "无"
    if progress.done:
        return "已完成"
    return f"{progress.got}/{progress.limit}" if progress.limit else "未完成"


class RoomState(BaseModel):
    room_id: int
    anchor_id: int
    nick: str = ""
    medal_level: int = 0
    today_feed: int = 0
    intimacy: int = 0
    next_intimacy: int = 0
    # 牌子熄灭后触发的储值任务已储满，与今日亲密度上限无关，只作状态展示
    reach_free_limit: bool = False
    # 任务面板的 is_lighted：True 点亮，False 全灰，全灰时跳过该房间所有任务；未拉面板前按点亮处理
    is_lighted: bool = True
    # 点亮来源：0 正常点亮，1 半灰
    light_source: int = 0
    # 储值任务已存储的亲密度
    free_intimacy: int = 0
    # 0 未开播 / 1 直播中，主来源是 panel 的 room_info.living_status，关注页开播列表只做上调补充
    live_status: int = 0
    # 当日已执行过点赞，无论面板是否确认都不再重复，跨天重置状态表时自动清空
    like_reported: bool = False
    # 当日由本工具发出的弹幕条数与是否已完成观看，执行只看这两项工具自己的记录，面板进度仅作展示
    danmaku_sent: int = 0
    watch_done: bool = False
    tasks: dict[str, TaskProgress] = Field(default_factory=dict)
    # 任务面板是否已在当日拉取过；启动时不再逐房间预拉，执行前按需补齐
    panel_checked: bool = False
    # 今日执行失败的任务类型，再次执行成功后清除，跨天随状态表重置
    failed_tasks: list[str] = Field(default_factory=list)
    day: str = ""

    def medal_state(self) -> MedalState:
        return MedalState(
            is_lighted=self.is_lighted,
            light_source=self.light_source,
            free_intimacy=self.free_intimacy,
            reach_free_limit=self.reach_free_limit,
        )


class _WatchEntry(NamedTuple):
    # 观看队列项：fixed_minutes 为 None 表示看到面板完成或下播，否则看到固定时长为止；day 为排入当日，跨天后作废
    room: RoomState
    fixed_minutes: int | None
    day: str = ""


class AccountState:
    # 单账号状态表：panel 建档、任务面板回填、每日重置与节流过滤

    def __init__(self, name: str = ""):
        self.name = name
        self.rooms: dict[int, RoomState] = {}
        # 牌子状态按房间号单独保存，跨天重置状态表时保留并随缓存落盘
        self.medals: dict[int, MedalState] = {}
        self.stats = DailyStats()

    def reset_if_new_day(self) -> None:
        today = date.today().isoformat()
        # 房间状态与执行次数同属一天，以 stats.day 为唯一依据一起重置；不能看单个房间的 day，面板拉取会把它盖成今天
        if self.stats.day != today:
            logger.info(f"[{self.name}账号] 跨天重置状态表")
            self.rooms.clear()
            self.stats = DailyStats(day=today)

    def apply_panel_medal(self, medal: dict) -> None:
        # panel 条目建档，字段按实际响应容错提取
        room_id = medal.get("room_info", {}).get("room_id", 0)
        anchor = medal.get("anchor_info", {})
        info = medal.get("medal", {})
        if not room_id:
            return
        state = self.rooms.get(room_id)
        if not state:
            # 新建房间沿用缓存的牌子状态，跨天重置后不必等任务面板即可跳过全灰牌子
            cached = self.medals.get(room_id)
            state = RoomState(
                room_id=room_id,
                anchor_id=info.get("target_id", 0),
                **(cached.model_dump() if cached else {}),
            )
            self.rooms[room_id] = state
        state.nick = anchor.get("nick_name", state.nick)
        state.medal_level = info.get("level", state.medal_level)
        state.today_feed = info.get("today_feed", state.today_feed)
        state.intimacy = info.get("intimacy", state.intimacy)
        state.next_intimacy = info.get("next_intimacy", state.next_intimacy)
        # 开播状态取 panel 自带的 room_info.living_status，覆盖全部粉丝牌房间且不多发请求
        living = (medal.get("room_info") or {}).get("living_status")
        if living is not None:
            # 轮播等其他取值与未开播同样处理，路由与界面只区分是否直播中
            state.live_status = 1 if int(living) == 1 else 0
        state.day = date.today().isoformat()

    def apply_task_panel(self, room_id: int, panel: dict) -> None:
        # GetActivatedMedalInfo 回填任务进度与免费亲密度上限标志
        state = self.rooms.get(room_id)
        if not state:
            return
        state.intimacy = panel.get("intimacy", state.intimacy)
        state.next_intimacy = panel.get("next_intimacy", state.next_intimacy)
        state.reach_free_limit = bool(panel.get("reach_free_intimacy_limit", False))
        # 面板未返回 is_lighted 时沿用上次取值，避免缺字段把牌子误判为全灰
        if panel.get("is_lighted") is not None:
            state.is_lighted = bool(panel["is_lighted"])
        state.light_source = int(panel.get("light_source") or 0)
        state.free_intimacy = int(panel.get("free_intimacy") or 0)
        self.medals[room_id] = state.medal_state()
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
        # 节流过滤：满级、牌子全灰、阈值达标与名单剔除；某类任务是否已做过由各任务按工具自己的当日记录判断
        result = []
        for state in self.rooms.values():
            if state.medal_level >= MEDAL_MAX_LEVEL:
                continue
            # 全灰牌子不接任何任务；储值已满只是状态，不作为剔除条件
            if not state.is_lighted:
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
            result.append(state)
        return result

    def pending_count(self, jump_type: str) -> int:
        # 单任务类型的未完成房间数，供路由统计；以工具自己的当日记录为准，不依赖面板进度
        finished = {
            "sendDanmu": lambda s: s.danmaku_sent >= DANMAKU_DAILY_LIMIT,
            "like": lambda s: s.like_reported,
            "watchLive": lambda s: s.watch_done,
        }.get(jump_type)
        return sum(1 for s in self.rooms.values() if finished and not finished(s))


# 点赞结束到刷新任务状态的间隔，服务端记入点赞有延迟，刚发完立刻拉会误判为未完成
LIKE_REFRESH_DELAY = 5
# 观看顺序里每个房间固定观看的分钟数：15 分钟结算 1 次，150 分钟正好做满每日 10 次上限
WATCH_ORDER_MINUTES = 150
# 观看心跳固定 60 秒一包，与入口包返回的 heartbeat_interval 一致，不作为配置项
WATCH_HEARTBEAT_CD = 60
# 每房间每日弹幕上限固定 10 条，与任务面板上限一致，仅作防护不进配置
DANMAKU_DAILY_LIMIT = 10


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
        # 观看串行队列：并发多房间服务端只结算一路，同一时刻只保持一个会话，其余房间排队
        self.watch_queue: deque[_WatchEntry] = deque()
        self.watch_queued: set[int] = set()
        self.watch_current: RoomState | None = None
        self.watch_runner: asyncio.Task | None = None
        self.like_tasks: dict[int, asyncio.Task] = {}
        self.status_tasks: dict[int, asyncio.Task] = {}
        # 各房间粉丝团表情按天缓存，缓存项为 (日期, 区间内可用表情)，跨天后重拉以反映牌子等级变化
        self.emotes: dict[int, tuple[str, list[Danmaku]]] = {}
        # 状态变更回调由调度器注入，用于标记状态表待落盘
        self.on_change: Callable[[], None] | None = None
        # 启动时是否已从本地缓存恢复状态表
        self.restored = False

    def _merged_settings(self) -> Settings:
        return Settings(**{**self.global_settings.model_dump(), **self.overrides})

    def refresh_settings(self) -> None:
        # 全局设置或账号级覆盖变更后重建该账号的有效配置
        self.settings = self._merged_settings()

    def restore_cache(self, entry: dict | None, medals: dict | None = None) -> bool:
        # 跨天缓存只剩 uid、昵称与牌子状态时也沿用，状态表由建表重建
        # 同一天的缓存直接恢复状态表与账号信息，启动时跳过登录验证与建表请求
        for room_id, fields in (medals or {}).items():
            try:
                self.state.medals[int(room_id)] = MedalState(**fields)
            except (ValidationError, TypeError, ValueError):
                continue
        if not entry:
            return False
        self.uid = int(entry.get("uid") or 0)
        self.state.name = entry.get("name") or self.state.name
        # 同日缓存带上当日执行次数，字段缺失或损坏时从零计数
        try:
            self.state.stats = DailyStats(**(entry.get("stats") or {}))
        except (ValidationError, TypeError):
            pass
        for item in entry.get("rooms") or []:
            try:
                room = RoomState(**item)
            except (ValidationError, TypeError):
                continue
            # 只恢复今天的房间：day 为其他日期的是跨天前的旧状态，即使缓存文件的 day 已写成今天也不能沿用
            if room.day != date.today().isoformat():
                continue
            # 开播状态不缓存，恢复后一律由接口重新拉取，避免沿用已过期的缓存值
            room.live_status = 0
            self.state.rooms[room.room_id] = room
            # 同日房间自带最新牌子状态，覆盖缓存段中的旧值
            self.state.medals[room.room_id] = room.medal_state()
        self.restored = bool(self.state.rooms)
        return self.restored

    def _touch(self) -> None:
        # 状态表有变更时通知调度器标记待落盘，写盘由定时器统一完成
        if self.on_change:
            self.on_change()

    def _mark_failed(self, room: RoomState, task: str) -> None:
        # 记录当日执行失败的任务类型供界面标注，同一任务只记一次
        if task not in room.failed_tasks:
            room.failed_tasks.append(task)
            self._touch()

    def _clear_failed(self, room: RoomState, task: str) -> None:
        if task in room.failed_tasks:
            room.failed_tasks.remove(task)
            self._touch()

    @property
    def account_tag(self) -> str:
        # 日志里账号统一以「uid账号」标识，登录验证前拿不到 uid 时用昵称代替
        return f"[{self.uid or self.state.name}账号]"

    def _room_tag(self, room: RoomState) -> str:
        # 日志里房间统一以「房间号房间」标识
        return f"[{room.room_id}房间]"

    async def bootstrap(self) -> None:
        # 固定流程：登录验证 → panel 建档 → 任务面板执行前按需拉取
        # 已有当日缓存时只跳过登录验证，panel 仍重拉一次以取得开播状态，开播状态不从缓存恢复
        if self.restored:
            logger.info(
                f"{self.account_tag} 已从本地缓存恢复 {len(self.state.rooms)} 个牌子，跳过登录验证，重拉开播状态"
            )
            await self._fill_all_tasks()
            return
        mine = await self.api.login_verify()
        self.uid = int(mine.get("mid") or self.uid or 0)
        self.state.name = mine.get("name") or self.state.name
        await self._fill_all_tasks()
        pending = self.state.pending_rooms(self.settings)
        logger.info(
            f"{self.account_tag} 建表完成：{len(self.state.rooms)} 个牌子，待做 {len(pending)} 个房间，"
            "任务面板将在执行前按需拉取"
        )

    async def _fill_all_tasks(self) -> None:
        # 全量建档：首启、跨天重置与缓存恢复后使用，只拉牌子列表与开播状态，不再逐房间预拉任务面板
        async for medal in self.api.get_fans_medals():
            self.state.apply_panel_medal(medal)
        await self._refresh_live_status()
        self._touch()

    async def _fetch_task_panel(self, room: RoomState) -> bool:
        # 拉取任务面板并回填进度，只用于展示执行结果与更新牌子状态；失败只记录不抛出，返回是否成功
        try:
            panel = await self.api.get_activated_medal_info(
                room.room_id, room.anchor_id
            )
        except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
            logger.warning(
                f"{self.account_tag}{self._room_tag(room)} 任务面板查询失败: {e}"
            )
            return False
        self.state.apply_task_panel(room.room_id, panel)
        self._touch()
        return True

    def _storage_allows(self, room: RoomState, task: str) -> bool:
        # 储值已满的牌子只执行设置里开启的任务类型，未储满不受影响
        allowed = {
            "danmaku": self.settings.storage_full_danmaku,
            "like": self.settings.storage_full_like,
            "watch": self.settings.storage_full_watch,
        }
        return not room.reach_free_limit or allowed[task]

    def _prepare_room(self, room: RoomState, task: str) -> bool:
        # 执行前只按工具掌握的牌子状态复核：全灰或储满后未开启该任务类型的房间不执行
        # 任务面板只用于展示执行结果与更新牌子状态，不作为执行前提，也不再在执行前逐房间拉取
        if not room.is_lighted:
            logger.info(
                f"{self.account_tag}{self._room_tag(room)} 牌子全灰，跳过所有任务"
            )
            return False
        if not self._storage_allows(room, task):
            logger.info(
                f"{self.account_tag}{self._room_tag(room)} 牌子储满，跳过{TASK_LABELS[task]}"
            )
            return False
        return True

    async def _refresh_live_status(self) -> None:
        # 开播状态主来源是 panel 建档时写入的 living_status，覆盖全部粉丝牌房间
        # App 关注页开播列表只作补充，把命中房间上调为直播中，覆盖 panel 可能滞后的情形；未命中不下调
        # 查询失败时保留 panel 的取值
        try:
            items = await self.api.get_my_following_live()
        except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
            logger.warning(f"{self.account_tag} 关注开播列表查询失败: {e}")
            return
        living: set[int] = set()
        for item in items or []:
            if not isinstance(item, dict) or not item.get("is_living"):
                continue
            try:
                living.add(int(item.get("uid", 0)))
            except (TypeError, ValueError):
                continue
        count = 0
        for room in self.state.rooms.values():
            if room.anchor_id in living and room.live_status != 1:
                room.live_status = 1
                count += 1
        if count:
            logger.info(
                f"{self.account_tag} 关注开播列表补充 {count} 个粉丝牌房间为直播中"
            )

    async def refresh(
        self, room_ids: set[int] | None = None, *, panels: bool = False
    ) -> None:
        # 刷新即上一轮的复检：跨天时先清空前一天的任务状态；panel 更新开播与亲密度，指定房间或手动全量刷新时才回填任务面板
        self.on_new_day()
        if not self.state.rooms:
            await self._fill_all_tasks()
            return
        async for medal in self.api.get_fans_medals():
            self.state.apply_panel_medal(medal)
        await self._refresh_live_status()
        self._touch()
        if room_ids is not None:
            # 指定房间刷新走任务状态事件，逐房间在日志输出主播当前信息，多个房间之间留出间隔避免触发风控
            targets = [r for r in self.state.rooms.values() if r.room_id in room_ids]
        elif panels:
            targets = list(self.state.rooms.values())
        else:
            return
        for index, room in enumerate(targets):
            if index:
                await asyncio.sleep(PANEL_FETCH_CD)
            # 全量刷新只回填不逐房间刷屏
            if room_ids is not None:
                await self.refresh_room_status(room)
            else:
                await self._fetch_task_panel(room)

    async def _danmaku_pool(self, room: RoomState) -> list[Danmaku]:
        # 弹幕内容池为文字池加上该房间区间内的粉丝团表情，表情为空时仅剩文字
        pool = [Danmaku(m) for m in self.settings.danmaku_pool]
        pool.extend(await self._room_emotes(room))
        return pool

    async def _room_emotes(self, room: RoomState) -> list[Danmaku]:
        # 粉丝团表情按设置区间取该房间表情包对应序号，序号从 1 起含两端；拉取失败只记录并退回文字池
        start, end = self.settings.danmaku_emote_range or (0, 0)
        if start == 0:
            return []
        today = date.today().isoformat()
        cached = self.emotes.get(room.room_id)
        if cached and cached[0] == today:
            return cached[1]
        try:
            pack = await self.api.get_room_emoticons(room.room_id)
        except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
            logger.warning(
                f"{self.account_tag}{self._room_tag(room)} 粉丝团表情拉取失败: {e}"
            )
            return []
        # 序号按表情包内全部表情计算以对齐客户端面板，无权限的表情不进入随机池
        picked = [
            Danmaku(emo["emoticon_unique"], emote=True)
            for emo in pack[start - 1 : end]
            if emo.get("emoticon_unique") and emo.get("perm", 1) == 1
        ]
        if not picked:
            logger.warning(
                f"{self.account_tag}{self._room_tag(room)} 第 {start}~{end} 个粉丝团表情不存在或不可用，仅发送文字弹幕"
            )
        self.emotes[room.room_id] = (today, picked)
        return picked

    @staticmethod
    def _pick_danmaku(pool: list[Danmaku]) -> tuple[Danmaku, Danmaku]:
        # 正文与软拦截重试各取一条，池内多于一条时重试换用不同内容以提高通过率
        msg = random.choice(pool)
        others = [m for m in pool if m != msg]
        return msg, random.choice(others) if others else msg

    async def run_danmaku(
        self, room_ids: set[int] | None = None, *, manual: bool = False
    ) -> None:
        # 弹幕任务：未开播的待做房间发满单轮条数，间隔 danmaku_cd，可按指定房间执行
        # 开播状态只约束自动调度，手动执行用户点名即发送；当日已发条数以工具自己的记录为准，面板进度仅作展示
        # 单轮条数为 0 视为关闭
        if self.settings.danmaku_count == 0:
            return
        targets = [
            r
            for r in self.state.pending_rooms(self.settings)
            if (room_ids is None or r.room_id in room_ids)
            and (manual or r.live_status != 1)
            and r.danmaku_sent < DANMAKU_DAILY_LIMIT
            and self._storage_allows(r, "danmaku")
        ]
        if not targets:
            return
        logger.info(f"{self.account_tag} 弹幕任务开始：{len(targets)} 个房间")
        # 跨天后前一天的房间状态已被清空，本轮在每个发送点前检查日期并停止
        day = date.today()
        for room in targets:
            if self._past_new_day(day):
                return
            if not self._prepare_room(room, "danmaku"):
                continue
            pool = await self._danmaku_pool(room)
            if not pool:
                logger.warning(
                    f"{self.account_tag}{self._room_tag(room)} 无可用弹幕内容，跳过"
                )
                continue
            logger.info(f"{self.account_tag}{self._room_tag(room)} 正在执行弹幕任务")
            sent = 0
            # 补足到每日上限为止，已发条数取工具自己的记录，不依赖面板是否已计入
            remaining = DANMAKU_DAILY_LIMIT - room.danmaku_sent
            for _ in range(min(self.settings.danmaku_count, remaining)):
                if self._past_new_day(day):
                    return
                try:
                    await self.api.send_danmaku(room.room_id, *self._pick_danmaku(pool))
                except BiliApiError as e:
                    logger.warning(
                        f"{self.account_tag}{self._room_tag(room)} 弹幕发送失败: {e}"
                    )
                    self._mark_failed(room, "sendDanmu")
                    break
                sent += 1
                room.danmaku_sent += 1
                self._clear_failed(room, "sendDanmu")
                await asyncio.sleep(self.settings.danmaku_cd)
            if sent:
                logger.info(
                    f"{self.account_tag}{self._room_tag(room)} 弹幕已执行 本轮 {sent} 条"
                )
            self.state.stats.danmaku_sent += sent
            if (
                sent
                and room.danmaku_sent - sent < DANMAKU_DAILY_LIMIT <= room.danmaku_sent
            ):
                # 本轮有发送且由此达到每日上限时记一次弹幕完成
                self.state.stats.danmaku_done += 1
            self._touch()
            # 发送后延后拉一次面板，只为把结果显示到面板上，不作为下一轮是否发送的依据
            if sent:
                self._schedule_status_refresh(room, report="sendDanmu")

    def start_like(
        self, room_ids: set[int] | None = None, *, manual: bool = False
    ) -> None:
        # 点赞任务：开播中的待做房间每天按 like_rounds 轮上报；like_cd=-1 表示关闭
        # 开播状态只约束自动调度，手动执行用户点名即上报；自动模式每轮都会经过这里，没有可执行房间时静默返回
        if self.settings.like_cd == -1:
            return
        targets = []
        for room in self.state.pending_rooms(self.settings):
            if room_ids is not None and room.room_id not in room_ids:
                continue
            if (
                (not manual and room.live_status != 1)
                or room.like_reported
                or not self._storage_allows(room, "like")
            ):
                continue
            existed = self.like_tasks.get(room.room_id)
            if existed and not existed.done():
                continue
            targets.append(room)
        if not targets:
            return
        # 多房间由同一个后台任务串行上报，同一房间的去重键仍指向这个任务
        task = asyncio.create_task(self._like_rooms(targets, manual=manual))
        for room in targets:
            self.like_tasks[room.room_id] = task

    async def _like_rooms(self, rooms: list[RoomState], *, manual: bool) -> None:
        # 房间之间间隔 like_cd 串行发送，同一秒并发多条点赞会被服务端静默丢弃
        # 执行与复检解耦：发出即记为已上报并另行延后复检，这里只统计已执行数
        logger.info(
            f"{self.account_tag} 点赞任务开始：{len(rooms)} 个房间各 {self.settings.like_rounds} 轮"
        )
        executed = 0
        for index, room in enumerate(rooms):
            if index:
                await asyncio.sleep(self.settings.like_cd)
            if await self._like_room(room, manual=manual):
                executed += 1
        logger.info(
            f"{self.account_tag} 点赞任务结束：{executed}/{len(rooms)} 个房间已执行"
        )

    async def _like_room(self, room: RoomState, *, manual: bool = False) -> bool:
        # 执行前只复核牌子状态，自动调度下已下播的房间直接退出；是否已点赞以工具自己的当日记录为准；返回是否已发出点赞
        if not self._prepare_room(room, "like"):
            return False
        if not manual and room.live_status != 1:
            return False
        logger.info(f"{self.account_tag}{self._room_tag(room)} 正在执行点赞任务")
        for attempt in range(self.settings.like_rounds):
            if attempt:
                await asyncio.sleep(self.settings.like_cd)
            # 点赞请求失败只报错不重试，同样记为已上报，避免下一轮对同一房间反复点赞
            try:
                await self.api.like_interact_v3(room.room_id, room.anchor_id, self.uid)
            except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
                logger.error(f"{self.account_tag}{self._room_tag(room)} 点赞失败: {e}")
                self._mark_failed(room, "like")
                room.like_reported = True
                self._touch()
                return False
        # 发出即记为已上报，当天不再重复，结果由独立任务延后复检
        room.like_reported = True
        self.state.stats.like_done += 1
        self._touch()
        logger.info(f"{self.account_tag}{self._room_tag(room)} 点赞已执行")
        self._schedule_status_refresh(room, report="like")
        return True

    def _schedule_status_refresh(
        self, room: RoomState, *, report: str | None = None
    ) -> None:
        # 点赞结束后延后触发任务状态刷新并点名报告点赞结果，任务单独登记以便账号移除时取消
        self.status_tasks[room.room_id] = asyncio.create_task(
            self._delayed_status_refresh(room, report)
        )

    async def _delayed_status_refresh(
        self, room: RoomState, report: str | None
    ) -> None:
        try:
            await asyncio.sleep(LIKE_REFRESH_DELAY)
            await self.refresh_room_status(room, report=report)
        finally:
            # 同一房间若已登记新的刷新任务，只清理指向自身的登记
            if self.status_tasks.get(room.room_id) is asyncio.current_task():
                del self.status_tasks[room.room_id]

    async def refresh_room_status(
        self, room: RoomState, *, report: str | None = None
    ) -> None:
        # 刷新任务状态事件：拉取面板并在日志输出主播当前信息，report 点名任务类型时才判定并报告该任务正常或异常
        # 跨天重置后状态表已换成新对象，旧房间不再刷新
        if self.state.rooms.get(room.room_id) is not room:
            return
        if not await self._fetch_task_panel(room):
            return
        live = "直播中" if room.live_status == 1 else "未开播"
        lighting = (
            "全灰" if not room.is_lighted else "半灰" if room.light_source else "点亮"
        )
        storage = "储值已满" if room.reach_free_limit else f"储值 {room.free_intimacy}"
        tasks = "，".join(
            f"{TASK_LABELS[t]} {_describe_progress(room.tasks.get(t))}"
            for t in ROUTED_TASKS
        )
        logger.info(
            f"{self.account_tag}{self._room_tag(room)} 当前状态：{live}，"
            f"粉丝牌 Lv.{room.medal_level}（{lighting}），今日亲密度 {room.today_feed}，"
            f"亲密度 {room.intimacy}/{room.next_intimacy}，{storage}，{tasks}"
        )
        if report:
            self._report_task(room, report)

    def _report_task(self, room: RoomState, task: str) -> None:
        # 只在调用方点名要某任务的结果时才下结论，面板确认记正常，否则记异常
        label = TASK_LABELS.get(task, task)
        progress = room.tasks.get(task)
        if progress and progress.done:
            self._clear_failed(room, task)
            logger.info(f"{self.account_tag}{self._room_tag(room)} {label}正常")
        else:
            self._mark_failed(room, task)
            logger.error(f"{self.account_tag}{self._room_tag(room)} {label}异常")

    def ensure_watch(
        self,
        room_ids: set[int],
        *,
        manual: bool = False,
        fixed_minutes: int | None = None,
    ) -> int:
        # 手动指定房间时插到等待队列最前；自动调度不经过此处，由 queue_watch_order 在开始时刻统一排定
        # manual 为假时只排开播中的房间，fixed_minutes 指定时会话到点即切换下一个房间；返回本次新排入数
        added = 0
        rooms = []
        for room in self.state.pending_rooms(self.settings):
            if room.room_id not in room_ids:
                continue
            if (not manual and room.live_status != 1) or not self._storage_allows(
                room, "watch"
            ):
                continue
            rooms.append(room)
        # 逐个插到队首会颠倒顺序，倒序插入使本次指定的房间按原顺序排在等待队列最前
        for room in reversed(rooms):
            added += self._enqueue_watch(room, fixed_minutes, front=True)
        if not added and room_ids:
            logger.info(
                f"{self.account_tag} 观看任务无可排入房间：未开播、已完成、已排队或已在观看中"
            )
        # 本次没有新排入但队列里仍有等待项时，也要确保串行执行任务在跑
        self._ensure_watch_runner()
        return added

    def _ensure_watch_runner(self) -> None:
        # 队列非空而执行任务已结束时重新拉起：会话异常中断后队列保留，下一轮调度或手动触发时由此恢复
        if self.watch_queue and (self.watch_runner is None or self.watch_runner.done()):
            self.watch_runner = asyncio.create_task(self._watch_runner())

    def _enqueue_watch(
        self, room: RoomState, fixed_minutes: int | None = None, front: bool = False
    ) -> int:
        # 队列里已有或正在观看的房间不重复排入；有排队项时确保串行执行任务在跑
        if room.room_id in self.watch_queued:
            return 0
        if (
            self.watch_current is not None
            and self.watch_current.room_id == room.room_id
        ):
            return 0
        entry = _WatchEntry(room, fixed_minutes, date.today().isoformat())
        if front:
            self.watch_queue.appendleft(entry)
        else:
            self.watch_queue.append(entry)
        self.watch_queued.add(room.room_id)
        if self.watch_current is not None:
            # 正在观看其他房间时只排队不建连，日志给出排位以便核对同一时刻只有一个会话
            logger.info(
                f"{self.account_tag}{self._room_tag(room)} 排队等待观看，"
                f"当前正在观看 {self._room_tag(self.watch_current)}，"
                f"前面还有 {len(self.watch_queue) - 1} 个房间"
            )
        self._ensure_watch_runner()
        return 1

    def _watch_order_capacity(self, start: datetime) -> int:
        # 按实际排定时刻到 24:00 的剩余时间估算能排几个房间，开始时刻已过或程序晚启动都按真实时间算
        return max((24 * 60 - start.hour * 60 - start.minute) // WATCH_ORDER_MINUTES, 0)

    def _watch_order_candidates(self) -> list[RoomState]:
        # 自动补排的候选：待做房间里按亲密度从高到低排序，已观看完成或储满后未开启观看的不选
        candidates = []
        for room in self.state.pending_rooms(self.settings):
            # 自动补位只选今天尚未看完的房间，是否看完以工具自己的记录为准
            if room.watch_done or not self._storage_allows(room, "watch"):
                continue
            candidates.append(room)
        candidates.sort(key=lambda room: room.intimacy, reverse=True)
        return candidates

    def queue_watch_order(self) -> None:
        # 到开始时刻按设置的顺序排定当天这一轮观看，排定后不再自动新增，只有手动执行观看可以插队
        # 每个房间固定观看 WATCH_ORDER_MINUTES 分钟，已完成的跳过；到 24:00 排不下的房间当场丢弃，不挂到跨天
        start = datetime.now()
        picked = []
        if self.settings.watch_order_rooms:
            for room_id in self.settings.watch_order_rooms:
                room = self.state.rooms.get(room_id)
                if room is None:
                    logger.warning(
                        f"{self.account_tag} 观看顺序里的房间没有粉丝牌，跳过: {room_id}"
                    )
                    continue
                # 观看顺序只排今天尚未看完的房间，是否看完以工具自己的记录为准
                if room.watch_done:
                    continue
                picked.append(room)
        capacity = self._watch_order_capacity(start)
        chosen = len(picked)
        # 开启自动补位时，已选房间排在前面，还能排下的空余位置按亲密度从高到低补满
        if self.settings.watch_order_autofill and chosen < capacity:
            chosen_ids = {room.room_id for room in picked}
            extra = [
                room
                for room in self._watch_order_candidates()
                if room.room_id not in chosen_ids
            ]
            picked += extra[: capacity - chosen]
            if len(picked) > chosen:
                logger.info(
                    f"{self.account_tag} 观看顺序已选 {chosen} 个，到 24:00 可排 {capacity} 个，"
                    f"空余 {len(picked) - chosen} 个位置按亲密度从高到低补位"
                )
        if len(picked) > capacity:
            dropped = [room.room_id for room in picked[capacity:]]
            logger.info(
                f"{self.account_tag} 观看顺序到 24:00 只排得下 {capacity} 个，"
                f"丢弃后面的 {len(dropped)} 个房间: {dropped}"
            )
            picked = picked[:capacity]
        slots = []
        for room in reversed(picked):
            self._enqueue_watch(room, WATCH_ORDER_MINUTES, front=True)
            slots.append(room)
        slots.reverse()
        if not slots:
            logger.info(f"{self.account_tag} 观看顺序没有可排房间")
            return
        end = start + timedelta(minutes=WATCH_ORDER_MINUTES * len(slots))
        logger.info(
            f"{self.account_tag} 观看顺序开始 {start:%H:%M} → 结束 {end:%H:%M}，"
            f"{len(slots)} 个房间各 {WATCH_ORDER_MINUTES} 分钟"
        )
        for index, room in enumerate(slots):
            begin = start + timedelta(minutes=WATCH_ORDER_MINUTES * index)
            finish = begin + timedelta(minutes=WATCH_ORDER_MINUTES)
            logger.info(
                f"{self.account_tag}{self._room_tag(room)} "
                f"计划 {begin:%H:%M}~{finish:%H:%M}"
            )

    async def _watch_runner(self) -> None:
        # 逐个房间建立会话，上一个结束（面板完成、下播或固定时长到）后才开始下一个
        while self.watch_queue:
            # 排队已跨天或距下一天不足一个固定时长时，剩余排队整体作废，不再建立会话
            if not self._watch_startable(self.watch_queue[0]):
                self.watch_queue.clear()
                self.watch_queued.clear()
                return
            entry = self.watch_queue.popleft()
            self.watch_queued.discard(entry.room.room_id)
            self.watch_current = entry.room
            self.watch_tasks[entry.room.room_id] = asyncio.current_task()
            try:
                await self._watch_session(entry.room, entry.fixed_minutes)
            except (BiliApiError, TimeoutError, aiohttp.ClientError) as e:
                # 心跳遇风控码或网络异常时服务端状态不明，不立刻对下一个房间建连，保留队列等下一轮调度或手动触发再拉起
                self._mark_failed(entry.room, "watchLive")
                logger.error(
                    f"{self.account_tag}{self._room_tag(entry.room)} 观看会话异常中断: {e}，"
                    f"剩余 {len(self.watch_queue)} 个房间保留在队列中"
                )
                return
            finally:
                self.watch_current = None
                self.watch_tasks.pop(entry.room.room_id, None)

    def stop(self) -> None:
        # 账号移除时取消全部后台任务
        if self.watch_runner is not None:
            self.watch_runner.cancel()
        self.watch_queue.clear()
        self.watch_queued.clear()
        self.watch_tasks.clear()
        self.watch_current = None
        for task in self.like_tasks.values():
            task.cancel()
        self.like_tasks.clear()
        for task in self.status_tasks.values():
            task.cancel()
        self.status_tasks.clear()

    def _watch_startable(self, entry: _WatchEntry) -> bool:
        # 跨天时程序挂起未及时清理的排队不再执行；距下一天按整分钟不足一个固定时长时不开始，会话不会跨到下一天
        if entry.day != date.today().isoformat():
            logger.info(
                f"{self.account_tag} 已跨天，前一天剩余 {len(self.watch_queue)} 个观看排队作废"
            )
            return False
        midnight = datetime.combine(date.today() + timedelta(days=1), dtime())
        left = round((midnight - datetime.now()).total_seconds() / 60)
        if left < WATCH_ORDER_MINUTES:
            logger.info(
                f"{self.account_tag} 距下一天不足 {WATCH_ORDER_MINUTES} 分钟，"
                f"剩余 {len(self.watch_queue)} 个房间今日不再观看"
            )
            return False
        return True

    def _past_new_day(self, day: date) -> bool:
        # 日期与任务开始时不同即已跨天，前一天的房间状态已被清空，调用方据此立即停止
        if date.today() == day:
            return False
        logger.info(f"{self.account_tag} 已跨天，终止本轮剩余任务")
        return True

    def on_new_day(self) -> None:
        # 跨天清理：清空前一天的房间与统计、当日表情缓存，终止点赞与状态刷新任务，观看排队整体作废
        # 当天已清理过则不重复；正在进行的观看会话不中断，开始前已保证当天内能做满固定时长
        if self.state.stats.day == date.today().isoformat():
            return
        self.state.reset_if_new_day()
        self.emotes.clear()
        for task in (*self.like_tasks.values(), *self.status_tasks.values()):
            task.cancel()
        self.like_tasks.clear()
        self.status_tasks.clear()
        self.watch_queue.clear()
        self.watch_queued.clear()
        self._touch()

    async def _watch_session(self, room: RoomState, fixed_minutes: int | None) -> None:
        # 单房间会话：入口包后每轮一包，watch_time 取真实间隔不伪造；下播、完成、风控码或固定时长到即终止
        # 建会话前只复核牌子状态，全灰或储满后未开启观看的房间不再建立心跳；是否开始不取决于面板进度
        if not self._prepare_room(room, "watch"):
            return
        logger.info(f"{self.account_tag}{self._room_tag(room)} 正在执行观看任务")
        loop = asyncio.get_running_loop()
        beats = 0
        try:
            detail = await self.api.get_info_by_room(room.room_id)
        except BiliApiError as e:
            logger.warning(
                f"{self.account_tag}{self._room_tag(room)} 房间详情获取失败: {e}"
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
                f"{self.account_tag}{self._room_tag(room)} 心跳入口包失败: {e}"
            )
            self._mark_failed(room, "watchLive")
            return
        # 计时从入口包成功后起算，首包仍是完整的一个心跳间隔，累计观看时长不因建连耗时短于固定时长
        started = loop.time()
        logger.info(
            f"{self.account_tag}{self._room_tag(room)} 观看会话建立 "
            f"interval={session.heartbeat_interval}，队列中还有 {len(self.watch_queue)} 个房间"
        )
        reason = ""
        while True:
            # 每包对齐到入口后的 60 秒网格，面板复检的耗时不累积到会话总时长，连续排队不会逐房间漂移
            await asyncio.sleep(
                max(started + (beats + 1) * WATCH_HEARTBEAT_CD - loop.time(), 0)
            )
            state = self.state.rooms.get(room.room_id)
            # 固定时长的观看不因下播中断，未开播房间单独观看同样计入时长
            if fixed_minutes is None and (state is None or state.live_status != 1):
                reason = "房间已下播"
                break
            # 面板只用于展示进度与发现目标已达成：显示已完成时不再继续；固定时长模式每 5 包复检一次，减少请求
            beats += 1
            if fixed_minutes is None or beats % 5 == 1:
                await self._fetch_task_panel(state or room)
            progress = (state or room).tasks.get("watchLive")
            if progress is not None and progress.done:
                reason = "面板确认观看完成"
                room.watch_done = True
                self.state.stats.watch_done += 1
                self._touch()
                break
            try:
                await self.api.mobile_heart_beat(session)
                self._clear_failed(room, "watchLive")
            except HeartbeatSignUnavailable:
                self._mark_failed(room, "watchLive")
                reason = "心跳签名规则不可用"
                break
            except BiliApiError as e:
                if e.code in (1012001, 1012002, 1012003):
                    # 101200x 为服务端终止会话的业务码（如 1012002 时间戳校验失败），非风控
                    logger.warning(
                        f"{self.account_tag}{self._room_tag(room)} 心跳终止: {e}"
                    )
                    self._mark_failed(room, "watchLive")
                    reason = "服务端终止会话"
                    break
                raise
            if (
                fixed_minutes is not None
                and loop.time() - started >= fixed_minutes * 60
            ):
                reason = f"固定时长 {fixed_minutes} 分钟已满"
                # 做满固定时长即视为当日观看已执行，记录在工具自己的状态里供后续排队判断
                room.watch_done = True
                self.state.stats.watch_done += 1
                self._touch()
                break
        # 结束日志写明原因与去向，与建立日志成对出现，核对串行队列时不必再靠时间戳推测
        nxt = (
            f"，接下来观看 {self._room_tag(self.watch_queue[0].room)}"
            if self.watch_queue
            else "，队列已空"
        )
        logger.info(
            f"{self.account_tag}{self._room_tag(room)} 观看会话结束：{reason}，心跳 {beats} 轮{nxt}"
        )


class Scheduler:
    # interval 轮询驱动，按各任务模式分发：scheduled 命中时刻、auto 每轮、manual 不触发

    def __init__(self, settings: Settings):
        self.settings = settings
        self.workers: list[AccountWorker] = []
        self.http_session: aiohttp.ClientSession | None = None
        self._rounding = False
        # 定时任务当日已触发的标记，按任务名分组，跨天自动清理
        self._fired: dict[str, set[str]] = {}
        self._cache, self._medals = load_state()
        self._dirty = False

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
        key = self._cache_key(access_key)
        worker.restore_cache(self._cache.get(key), self._medals.get(key))
        worker.on_change = self.mark_dirty
        self.workers.append(worker)
        return worker

    @staticmethod
    def _cache_key(access_key: str) -> str:
        # 缓存以 access_key 的摘要为键，文件中不保存凭证本身
        return hashlib.sha256(access_key.encode()).hexdigest()[:16]

    def mark_dirty(self) -> None:
        # 只置标记不做 IO，落盘交给 flush_state
        self._dirty = True

    def flush_state(self) -> None:
        # 状态表落盘，同一天内重启直接恢复；写成功才清脏标记，失败由下一轮定时器重试
        if not self._dirty:
            return
        # accounts 只在当天有效，medals 跨天保留牌子点亮与储值状态
        saved = save_state(
            {
                self._cache_key(worker.access_key): {
                    "uid": worker.uid,
                    "name": worker.state.name,
                    "stats": worker.state.stats.model_dump(),
                    "rooms": [
                        room.model_dump() for room in worker.state.rooms.values()
                    ],
                }
                for worker in self.workers
            },
            {
                self._cache_key(worker.access_key): {
                    str(room_id): medal.model_dump()
                    for room_id, medal in worker.state.medals.items()
                }
                for worker in self.workers
            },
        )
        if saved:
            self._dirty = False

    async def state_flush_loop(self) -> None:
        # 定时回写内存中的状态表
        while True:
            await asyncio.sleep(STATE_FLUSH_INTERVAL)
            self.flush_state()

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
                logger.error(f"{worker.account_tag} 建表失败: {e}")

    def _within_window(self, hhmm: str, now: datetime) -> bool:
        # 严格按时刻：只有轮询落在 [时刻, 时刻 + 轮询间隔) 内才算命中，程序未运行而错过的时刻不补做
        hour, _, minute = hhmm.partition(":")
        at = datetime.combine(now.date(), dtime(int(hour), int(minute)))
        return at <= now < at + timedelta(seconds=self.settings.interval)

    def _due_scheduled(self, task: str, now: datetime) -> bool:
        # 落在命中窗口内且当日未触发的时刻返回 True；标记在 _run_round 真正启动后才写入，避免同一窗口内重复触发
        today = now.date().isoformat()
        fired = self._fired.setdefault(task, set())
        self._fired[task] = {k for k in fired if k.startswith(today)}
        return any(
            self._within_window(t, now) and f"{today} {t}" not in self._fired[task]
            for t in self.settings.task_times(task)
        )

    def triggered_tasks(self, now: datetime) -> set[str]:
        # auto 每轮触发；scheduled 轮询落在时刻的命中窗口内才触发；manual 不触发；观看的自动由观看顺序单独驱动，不进本集合
        tasks: set[str] = set()
        for task in _TASK_MODES:
            if task == "watch":
                continue
            mode = self.settings.task_mode(task)
            if mode == "auto" or mode == "scheduled" and self._due_scheduled(task, now):
                tasks.add(task)
        return tasks

    async def run_tasks_now(
        self,
        task: str = "all",
        account: str | None = None,
        room_ids: list[int] | None = None,
        *,
        manual: bool = False,
    ) -> None:
        # 手动执行：按任务类型/账号/房间过滤，先刷新状态再路由执行
        # manual 仅由操作列单行执行携带以跳过开播状态路由，顶部触发仍按自动逻辑
        # 多房间共用一次刷新，任务面板由各类任务执行前按需拉取，不逐房间重复拉全量 panel
        rooms = set(room_ids) if room_ids else None
        selected = [t for t in TASK_NAMES if task in ("all", t)]
        scope = _scope_text(rooms)
        self._rounding = True
        try:
            workers = []
            for worker in self.workers:
                if account is not None and worker.state.name != account:
                    continue
                if rooms is not None and not rooms & worker.state.rooms.keys():
                    continue
                if not worker.enabled:
                    logger.info(f"{worker.account_tag} 账号已停用，忽略手动任务")
                    continue
                try:
                    await worker.refresh()
                    workers.append(worker)
                except BiliApiError as e:
                    logger.error(f"{worker.account_tag} 刷新失败，本轮跳过: {e}")
            for name in selected:
                logger.info(f"[调度] 开始执行{TASK_NAMES[name]}：{scope}")
                for worker in workers:
                    try:
                        if name == "like":
                            worker.start_like(room_ids=rooms, manual=manual)
                            # 点赞是后台串行任务，等它跑完再记完成，否则完成日志会先于点赞动作出现
                            like_tasks = {id(t): t for t in worker.like_tasks.values()}
                            if like_tasks:
                                await asyncio.gather(
                                    *like_tasks.values(), return_exceptions=True
                                )
                        elif name == "watch":
                            # 不带房间时按自动逻辑排当天这一轮，指定房间时直接观看所选房间
                            if rooms is None:
                                worker.queue_watch_order()
                            else:
                                worker.ensure_watch(rooms, manual=manual)
                        else:
                            await worker.run_danmaku(room_ids=rooms, manual=manual)
                    except BiliApiError as e:
                        logger.error(
                            f"{worker.account_tag} {TASK_NAMES[name]}失败: {e}"
                        )
                note = "，会话由队列依次执行" if name == "watch" else ""
                logger.info(f"[调度] 完成执行{TASK_NAMES[name]}：{scope}{note}")
        finally:
            self._rounding = False

    async def refresh_now(
        self,
        account: str | None = None,
        room_ids: list[int] | None = None,
    ) -> None:
        # 手动刷新：按账号/房间过滤，只更新开播状态、亲密度与任务面板，不执行任务
        rooms = set(room_ids) if room_ids else None
        self._rounding = True
        try:
            logger.info(f"[调度] 开始刷新：{_scope_text(rooms)}")
            for worker in self.workers:
                if account is not None and worker.state.name != account:
                    continue
                if rooms is not None and not rooms & worker.state.rooms.keys():
                    continue
                if not worker.enabled:
                    logger.info(f"{worker.account_tag} 账号已停用，忽略手动刷新")
                    continue
                try:
                    await worker.refresh(rooms, panels=True)
                except BiliApiError as e:
                    logger.error(f"{worker.account_tag} 刷新失败: {e}")
            logger.info(f"[调度] 完成刷新：{_scope_text(rooms)}")
        finally:
            self._rounding = False

    def on_new_day(self) -> None:
        # 过了零点：清空前一天的触发记录与各账号任务状态，终止执行中的点赞，观看排队作废，随即落盘
        logger.info("[调度] 已跨天，清空前一天的任务状态并终止执行中的任务")
        self._fired.clear()
        for worker in self.workers:
            worker.on_new_day()
        self.flush_state()

    async def day_rollover_loop(self) -> None:
        # 跨天守护：睡到下一个零点执行一次新一天处理；提前唤醒或时钟回拨时重新等待，处理动作只落在新的那一天
        while True:
            now = datetime.now()
            await asyncio.sleep(
                max(
                    (
                        datetime.combine(now.date() + timedelta(days=1), dtime()) - now
                    ).total_seconds(),
                    1,
                )
            )
            if datetime.now().date() != now.date():
                self.on_new_day()

    async def run_forever(self) -> None:
        while True:
            await asyncio.sleep(self.settings.interval)
            now = datetime.now()
            tasks = self.triggered_tasks(now)
            # 观看自动模式在开始时刻的命中窗口内触发一次
            watch_order = self._watch_order_due(now)
            if tasks or watch_order:
                # 手动触发的一轮未结束时等待其结束，命中窗口内的本次触发已判定成立，不能因跳过而丢失
                while self._rounding:
                    await asyncio.sleep(1)
                await self._run_round(tasks, now=now, watch_order=watch_order)

    def _watch_order_due(self, now: datetime) -> bool:
        # 观看自动模式的唯一触发：手动模式或未配置开始时刻时不启用，轮询落在开始时刻的命中窗口内且当日未触发才返回 True
        if self.settings.watch_mode != "auto":
            return False
        start = self.settings.watch_order_start
        if not start:
            return False
        today = now.date().isoformat()
        fired = self._fired.setdefault("watch_order", set())
        self._fired["watch_order"] = {k for k in fired if k.startswith(today)}
        return self._within_window(start, now) and (
            f"{today} {start}" not in self._fired["watch_order"]
        )

    async def _run_round(
        self, tasks: set[str], *, now: datetime, watch_order: bool = False
    ) -> None:
        # 一轮：刷新（复检）→ 按本 tick 触发的任务集合路由执行，观看自动模式命中开始时刻时按顺序排当天这一轮
        self._rounding = True
        try:
            today = now.date().isoformat()
            for task in tasks:
                if self.settings.task_mode(task) == "scheduled":
                    for t in self.settings.task_times(task):
                        if self._within_window(t, now):
                            self._fired.setdefault(task, set()).add(f"{today} {t}")
            if watch_order:
                self._fired.setdefault("watch_order", set()).add(
                    f"{today} {self.settings.watch_order_start}"
                )
            # 只有定时触发的任务才通知，自动模式每轮都经过这里不打印
            scheduled = [
                t
                for t in TASK_NAMES
                if t in tasks and self.settings.task_mode(t) == "scheduled"
            ]
            for name in scheduled:
                logger.info(f"[调度] 开始执行{TASK_NAMES[name]}：全部房间")
            for worker in self.workers:
                if not worker.enabled:
                    continue
                try:
                    await worker.refresh()
                    if watch_order:
                        worker.queue_watch_order()
                    if "danmaku" in tasks:
                        await worker.run_danmaku()
                    if "like" in tasks:
                        worker.start_like()
                except BiliApiError as e:
                    logger.error(f"{worker.account_tag} 本轮失败: {e}")
            for name in scheduled:
                logger.info(f"[调度] 完成执行{TASK_NAMES[name]}：全部房间")
        finally:
            self._rounding = False
