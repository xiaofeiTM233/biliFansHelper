# scripts/verify_state.py
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.config import Settings
from src.scheduler import AccountState

state = AccountState("验收")

# panel 建档
state.apply_panel_medal({
    "room_info": {"room_id": 100},
    "anchor_info": {"nick_name": "主播A", "live_status": 1},
    "medal": {"target_id": 1001, "level": 20, "today_feed": 5, "intimacy": 770, "next_intimacy": 8760},
})
state.apply_panel_medal({
    "room_info": {"room_id": 200},
    "anchor_info": {"nick_name": "主播B", "live_status": 0},
    "medal": {"target_id": 2002, "level": 120, "today_feed": 0},
})
assert set(state.rooms) == {100, 200}

# 任务面板回填
state.apply_task_panel(100, {
    "intimacy": 800,
    "next_intimacy": 8760,
    "reach_free_intimacy_limit": False,
    "task_info": [
        {"jump_type": "sendDanmu", "sub_title": "每日上限 0/10", "is_done": False},
        {"jump_type": "like", "sub_title": "每日上限 0/10", "is_done": False},
        {"jump_type": "watchLive", "sub_title": "每日上限 0/10", "is_done": False},
        {"jump_type": "sendGift", "sub_title": "每日上限 0/999", "is_done": False},
    ],
})
room = state.rooms[100]
assert room.tasks["sendDanmu"].got == 0 and room.tasks["sendDanmu"].limit == 10
assert "sendGift" not in room.tasks, "投喂类不应进入状态表"
# 开播状态统一由关注页开播列表刷新，panel 条目里的开播字段不再采信
assert state.rooms[100].live_status == 0, "开播状态不应取 panel 字段"

settings = Settings()
pending = state.pending_rooms(settings)
# 满级房间剔除，仅剩 100
assert [s.room_id for s in pending] == [100]

# 免费亲密度已满的房间剔除
state.apply_task_panel(100, {"reach_free_intimacy_limit": True, "task_info": []})
assert state.pending_rooms(settings) == []

# 恢复未满并验证任务计数
state.apply_task_panel(100, {"reach_free_intimacy_limit": False, "task_info": [
    {"jump_type": "sendDanmu", "sub_title": "每日上限 10/10", "is_done": True},
    {"jump_type": "like", "sub_title": "每日上限 0/10", "is_done": False},
]})
assert state.pending_count("sendDanmu") == 0
assert state.pending_count("like") == 1

# 黑名单剔除
settings.blacklist = [1001]
assert state.pending_rooms(settings) == []

print("verify state: OK")
