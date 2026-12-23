# scripts/verify_scheduler.py
import asyncio
import sys
from datetime import datetime
from datetime import time as dtime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.config import Settings
from src.log import setup_logging
from src.scheduler import AccountWorker, Scheduler

setup_logging()


class StubApi:
    # 打桩：记录调用并返回固定数据
    def __init__(self):
        self.danmaku_sent = []
        self.likes = []
        self.medal_pages = []

    async def login_verify(self):
        return {"mid": 42, "name": "验收号"}

    async def get_room_status_by_uids(self, uids):
        return {
            str(uid): {"uid": uid, "live_status": 1 if uid == 2002 else 0}
            for uid in uids
        }

    async def get_fans_medals(self):
        for medal in self.medal_pages:
            yield medal

    async def get_activated_medal_info(self, room_id, target_id):
        return {
            "reach_free_intimacy_limit": False,
            "task_info": [
                {
                    "jump_type": "sendDanmu",
                    "sub_title": "每日上限 0/10",
                    "is_done": False,
                },
                {"jump_type": "like", "sub_title": "每日上限 0/10", "is_done": False},
                {
                    "jump_type": "watchLive",
                    "sub_title": "每日上限 0/10",
                    "is_done": False,
                },
            ],
        }

    async def send_danmaku(self, room_id, msg):
        self.danmaku_sent.append((room_id, msg))
        return msg

    async def like_interact_v3(self, room_id, anchor_id, uid, buvid3=""):
        self.likes.append((room_id, uid, buvid3))

    async def get_buvid3(self):
        return "b3"


async def main() -> None:
    settings = Settings(like_cd=0, danmaku_cd=0, danmaku_count=2)
    stub = StubApi()
    stub.medal_pages = [
        {
            "room_info": {"room_id": 100},
            "anchor_info": {"nick_name": "未播", "live_status": 0},
            "medal": {"target_id": 1001, "level": 10, "today_feed": 0},
        },
        {
            "room_info": {"room_id": 200},
            "anchor_info": {"nick_name": "开播", "live_status": 1},
            "medal": {"target_id": 2002, "level": 10, "today_feed": 0},
        },
    ]

    worker = AccountWorker("验收号", "ak", None, settings)
    worker.api = stub
    await worker.bootstrap()
    assert worker.uid == 42
    assert set(worker.state.rooms) == {100, 200}

    # 弹幕只发未开播房间，单轮 2 条
    await worker.run_danmaku()
    rooms_sent = {room for room, _ in stub.danmaku_sent}
    assert rooms_sent == {100}, f"弹幕应只发未开播房间，实际 {rooms_sent}"
    assert len(stub.danmaku_sent) == 2

    # 跨天重置后 refresh 走全量回填
    worker.state.reset_if_new_day()
    worker.state.rooms.clear()
    await worker.refresh()
    assert set(worker.state.rooms) == {100, 200}
    assert "sendDanmu" in worker.state.rooms[100].tasks

    # 弹幕时刻触发：命中当日时刻只触发一次，未到时刻不触发
    scheduler = Scheduler(settings)
    now = datetime.combine(datetime.now().date(), dtime(4, 0))
    assert scheduler.check_danmaku_trigger(now) is True
    assert scheduler.check_danmaku_trigger(now) is False
    early = datetime.combine(datetime.now().date(), dtime(3, 59))
    assert scheduler.check_danmaku_trigger(early) is False

    # 单房间过滤：弹幕只给指定房间，点赞按房间后台执行
    stub.danmaku_sent.clear()
    await worker.run_danmaku(room_id=200)
    assert stub.danmaku_sent == []
    await worker.run_danmaku(room_id=100)
    assert {room for room, _ in stub.danmaku_sent} == {100}

    worker.buvid3 = "b3"
    worker.start_like(room_id=100)
    assert not worker.like_tasks
    worker.start_like(room_id=200)
    assert 200 in worker.like_tasks and 100 not in worker.like_tasks
    await worker.like_tasks[200]
    # 单次上报 300 个赞且带上自己的 uid 与 buvid3，同一房间当天不再重复
    assert stub.likes == [(200, 42, "b3")], stub.likes
    worker.start_like(room_id=200)
    await asyncio.sleep(0)
    assert len(stub.likes) == 1 and worker.state.rooms[200].like_reported is True

    # 手动任务入口：按账号与房间单独执行
    scheduler.workers.append(worker)
    stub.danmaku_sent.clear()
    await scheduler.run_tasks_now("danmaku", account="验收号", room_id=100)
    assert {room for room, _ in stub.danmaku_sent} == {100}

    print("verify scheduler: OK")


asyncio.run(main())
