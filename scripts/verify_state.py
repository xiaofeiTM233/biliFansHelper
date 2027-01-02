# scripts/verify_state.py
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.config import Settings
from src.scheduler import AccountState

state = AccountState("验收")

# panel 建档
state.apply_panel_medal(
    {
        "room_info": {"room_id": 100, "living_status": 1},
        "anchor_info": {"nick_name": "主播A"},
        "medal": {
            "target_id": 1001,
            "level": 20,
            "today_feed": 5,
            "intimacy": 770,
            "next_intimacy": 8760,
        },
    }
)
state.apply_panel_medal(
    {
        "room_info": {"room_id": 200, "living_status": 0},
        "anchor_info": {"nick_name": "主播B"},
        "medal": {"target_id": 2002, "level": 120, "today_feed": 0},
    }
)
assert set(state.rooms) == {100, 200}

# 任务面板回填
state.apply_task_panel(
    100,
    {
        "intimacy": 800,
        "next_intimacy": 8760,
        "reach_free_intimacy_limit": False,
        "task_info": [
            {"jump_type": "sendDanmu", "sub_title": "每日上限 0/10", "is_done": False},
            {"jump_type": "like", "sub_title": "每日上限 0/10", "is_done": False},
            {"jump_type": "watchLive", "sub_title": "每日上限 0/10", "is_done": False},
            {"jump_type": "sendGift", "sub_title": "每日上限 0/999", "is_done": False},
        ],
    },
)
room = state.rooms[100]
assert room.tasks["sendDanmu"].got == 0 and room.tasks["sendDanmu"].limit == 10
assert "sendGift" not in room.tasks, "投喂类不应进入状态表"
# 开播状态取 panel 自带的 room_info.living_status，轮播等非 1 取值按未开播处理
assert state.rooms[100].live_status == 1
assert state.rooms[200].live_status == 0

settings = Settings()
pending = state.pending_rooms(settings)
# 等级不作为剔除条件，两个房间都待做
assert [s.room_id for s in pending] == [100, 200]

# 储值已满只是状态不剔除，全灰牌子才跳过所有任务
state.apply_task_panel(100, {"reach_free_intimacy_limit": True, "task_info": []})
assert [s.room_id for s in state.pending_rooms(settings)] == [100, 200]
state.apply_task_panel(100, {"is_lighted": False, "task_info": []})
assert [s.room_id for s in state.pending_rooms(settings)] == [200]

# 重新点亮并验证任务计数：弹幕与观看是否做完只看工具自己的记录，面板进度仅作展示
state.apply_task_panel(
    100,
    {
        "is_lighted": True,
        "reach_free_intimacy_limit": False,
        "task_info": [
            {"jump_type": "sendDanmu", "sub_title": "每日上限 10/10", "is_done": True},
            {"jump_type": "like", "sub_title": "每日上限 0/10", "is_done": False},
        ],
    },
)
assert state.pending_count("sendDanmu") == 2, "面板已完成不应代替工具自己的发送记录"
state.rooms[100].danmaku_sent = 10
assert state.pending_count("sendDanmu") == 1
assert state.pending_count("like") == 2

# 黑名单剔除
settings.blacklist = [1001]
assert [s.room_id for s in state.pending_rooms(settings)] == [200]

print("verify state: OK")
