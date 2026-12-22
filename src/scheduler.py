# src/scheduler.py
import re
from datetime import date

from pydantic import BaseModel, Field

from .log import logger

MEDAL_MAX_LEVEL = 120
_TASK_PROGRESS = re.compile(r"(\d+)\s*/\s*(\d+)")
# 任务面板仅路由这三类，投喂类不做
ROUTED_TASKS = ("sendDanmu", "like", "watchLive")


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
    tasks: dict[str, TaskProgress] = Field(default_factory=dict)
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
        # panel 的开播字段名随版本变动，依次尝试
        for key in ("live_status", "is_alive_room", "is_alive"):
            if key in anchor:
                value = anchor[key]
                state.live_status = int(value) if not isinstance(value, bool) else int(value)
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
                progress.got, progress.limit = int(matched.group(1)), int(matched.group(2))
            state.tasks[jump_type] = progress
        state.day = date.today().isoformat()

    def pending_rooms(self, settings) -> list[RoomState]:
        # 节流过滤：满级、免费亲密度已满、阈值达标、名单与全完成均剔除
        result = []
        for state in self.rooms.values():
            if state.medal_level >= MEDAL_MAX_LEVEL:
                continue
            if state.reach_free_limit:
                continue
            if settings.min_intimacy_threshold and state.today_feed >= settings.min_intimacy_threshold:
                continue
            if settings.whitelist and state.anchor_id not in settings.whitelist:
                continue
            if state.anchor_id in settings.blacklist:
                continue
            if not any(not p.done for p in state.tasks.values()):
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
