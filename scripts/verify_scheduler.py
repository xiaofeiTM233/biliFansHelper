# scripts/verify_scheduler.py
import asyncio
import json
import sys
import tempfile
from datetime import date, datetime
from datetime import time as dtime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src import scheduler as scheduler_mod
from src import state_cache
from src.api import BiliApi, BiliApiError
from src.config import Settings
from src.log import setup_logging
from src.scheduler import AccountWorker, Scheduler, TaskProgress

setup_logging()


class Clock(datetime):
    # 验收用可控时钟：替换调度模块里的 datetime，now() 返回设定时刻，跨天与距下一天剩余时长的判断不依赖真实运行时刻
    fixed = datetime(2026, 1, 1, 12, 0, 0)

    @classmethod
    def now(cls, tz=None):
        return cls.fixed


def _like_running(worker: AccountWorker, room_id: int) -> bool:
    # 房间是否仍有未结束的点赞任务，已完成的登记不算
    task = worker.like_tasks.get(room_id)
    return task is not None and not task.done()


class StubApi:
    # 打桩：记录调用并返回固定数据
    def __init__(self):
        self.danmaku_sent = []
        self.likes = []
        self.medal_pages = []
        self.login_calls = 0
        self.following_calls = 0
        self.following_live = []
        self.liked_rooms = set()
        self.drop_like_rooms = set()
        self.fail_like_rooms = set()
        # fail_danmaku_rooms 内的房间弹幕发送抛错，模拟风控或鉴权异常
        self.fail_danmaku_rooms = set()
        self.gray_rooms = set()
        self.full_rooms = set()
        # 各房间粉丝团表情包打桩数据与拉取计数，fail_emote_rooms 内的房间拉取抛错
        self.emoticons = {}
        self.emote_calls = 0
        self.fail_emote_rooms = set()
        self.buvid = "XU" + "0" * 35
        # 心跳打桩：记录每包的房间与序号，beats_per_room 内的房间发满指定包数后面板显示观看完成
        self.beats = []
        self.beats_per_room = {}
        self.watched = {}
        # fail_beat_rooms 内的房间心跳包抛出非 101200x 业务码，模拟风控或鉴权异常
        self.fail_beat_rooms = set()

    async def login_verify(self):
        self.login_calls += 1
        return {"mid": 42, "name": "验收号"}

    async def get_my_following_live(self):
        self.following_calls += 1
        return self.following_live

    async def get_fans_medals(self):
        for medal in self.medal_pages:
            yield medal

    async def get_activated_medal_info(self, room_id, target_id):
        # 面板反映点赞是否已计入，被标记为静默丢弃的房间点赞后仍显示未完成
        return {
            "reach_free_intimacy_limit": room_id in self.full_rooms,
            # is_lighted 反映牌子是否点亮，被标记为全灰的房间执行前应跳过
            "is_lighted": room_id not in self.gray_rooms,
            "light_source": 0,
            "free_intimacy": 0,
            "task_info": [
                {
                    "jump_type": "sendDanmu",
                    "sub_title": "每日上限 0/10",
                    "is_done": False,
                },
                {
                    "jump_type": "like",
                    "sub_title": "每日上限 0/10",
                    "is_done": room_id in self.liked_rooms,
                },
                {
                    "jump_type": "watchLive",
                    "sub_title": "每日上限 0/10",
                    "is_done": self.watched.get(room_id, 0)
                    >= self.beats_per_room.get(room_id, 3),
                },
            ],
        }

    async def get_room_emoticons(self, room_id):
        self.emote_calls += 1
        if room_id in self.fail_emote_rooms:
            raise BiliApiError(-352, "鉴权无效")
        return self.emoticons.get(room_id, [])

    async def send_danmaku(self, room_id, content, retry):
        if room_id in self.fail_danmaku_rooms:
            raise BiliApiError(-352, "鉴权无效")
        self.danmaku_sent.append((room_id, content))
        return content.msg

    async def like_interact_v3(self, room_id, anchor_id, uid):
        self.likes.append((room_id, uid))
        if room_id in self.fail_like_rooms:
            raise BiliApiError(-352, "鉴权无效")
        if room_id not in self.drop_like_rooms:
            self.liked_rooms.add(room_id)

    async def get_info_by_room(self, room_id):
        return {"room_info": {"parent_area_id": 6, "area_id": 283, "up_session": ""}}

    async def mobile_entry(self, session):
        session.secret_key = "stub-key"
        session.secret_rule = [1]
        session.heartbeat_interval = 60
        session.entry_timestamp = 1_700_000_000

    async def mobile_heart_beat(self, session):
        if session.room_id in self.fail_beat_rooms:
            raise BiliApiError(-352, "鉴权无效")
        session.next_beat()
        self.beats.append((session.room_id, session.seq_id))
        self.watched[session.room_id] = self.watched.get(session.room_id, 0) + 1
        return {"timestamp": session.timestamp + session.watch_time}


async def main() -> None:
    # 复检延迟归零，验收时不必真等 5 秒
    scheduler_mod.LIKE_REFRESH_DELAY = 0
    # 观看心跳间隔归零，验收时不必真等 60 秒
    scheduler_mod.WATCH_HEARTBEAT_CD = 0
    # 时钟固定在当天中午，剩余时长充足，观看排队不会被距下一天不足的判断拦下
    Clock.fixed = datetime.combine(date.today(), dtime(12, 0))
    scheduler_mod.datetime = Clock
    settings = Settings(like_cd=0, danmaku_cd=0, danmaku_count=2)
    stub = StubApi()
    stub.medal_pages = [
        {
            "room_info": {"room_id": 100, "living_status": 0},
            "anchor_info": {"nick_name": "未播"},
            "medal": {"target_id": 1001, "level": 10, "today_feed": 0},
        },
        {
            "room_info": {"room_id": 200, "living_status": 1},
            "anchor_info": {"nick_name": "开播"},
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
    assert (
        worker.state.stats.danmaku_sent == 2 and worker.state.stats.danmaku_done == 0
    ), "弹幕次数应按实际发送累加，未达上限不记完成"

    # 跨天重置后 refresh 走全量回填；面板改为执行前按需拉取，建表时不应预拉
    worker.state.reset()
    worker.state.rooms.clear()
    await worker.refresh()
    assert set(worker.state.rooms) == {100, 200}
    assert all(not r.panel_checked for r in worker.state.rooms.values()), (
        "建表不应预拉任务面板"
    )
    assert await worker._fetch_task_panel(worker.state.rooms[100]) is True
    assert "sendDanmu" in worker.state.rooms[100].tasks

    # 模式分发：manual 不触发，每轮轮询触发的模式每轮触发，按时刻触发的模式只在轮询落入时刻的命中窗口时触发一次，未到或错过都不触发
    scheduler = Scheduler(settings)
    now = datetime.combine(datetime.now().date(), dtime(4, 0))
    assert scheduler.triggered_tasks(now) == set(), "默认全手动不应触发任何任务"
    scheduler.settings.like_mode = "auto"
    scheduler.settings.danmaku_mode = "sequential"
    scheduler.settings.watch_mode = "scheduled"
    # 观看定时由观看顺序单独驱动，不进每轮任务集合
    assert scheduler.triggered_tasks(now) == {"like", "danmaku"}, (
        "观看定时不应按每轮轮询触发"
    )
    await scheduler._run_round({"danmaku"}, now=now)
    assert scheduler.triggered_tasks(now) == {"like"}, (
        "按时刻触发的任务当日命中后不应重复触发"
    )
    # 严格按时刻：时刻已过但轮询不在命中窗口内时不补做
    late = datetime.combine(datetime.now().date(), dtime(9, 0))
    assert scheduler.triggered_tasks(late) == {"like"}, "错过的时刻不应补做"
    early = datetime.combine(datetime.now().date(), dtime(3, 59))
    scheduler._fired.clear()
    scheduler.settings.like_mode = "manual"
    assert scheduler.triggered_tasks(early) == set(), "未到时刻不应触发"

    # 指定房间过滤：弹幕只给指定房间，点赞按房间后台执行
    stub.danmaku_sent.clear()
    await worker.run_danmaku(room_ids={200})
    assert stub.danmaku_sent == []
    await worker.run_danmaku(room_ids={100})
    assert {room for room, _ in stub.danmaku_sent} == {100}

    worker.start_like(room_ids={100})
    assert not worker.like_tasks
    worker.start_like(room_ids={200})
    assert 200 in worker.like_tasks and 100 not in worker.like_tasks
    await worker.like_tasks[200]
    # 单次上报 300 个赞且带上自己的 uid，发出即记为已上报，同一房间当天不再重复
    assert stub.likes == [(200, 42)], stub.likes
    assert worker.state.rooms[200].like_reported, "点赞发出后应立即记为已上报"
    # 结果由独立任务延后复检：面板确认完成时进度记为完成，复检结束清理登记
    await worker.status_tasks[200]
    assert worker.state.rooms[200].tasks["like"].done, "复检确认后进度应记为完成"
    assert 200 not in worker.status_tasks, "刷新结束后应清理登记"
    assert "like" not in worker.state.rooms[200].failed_tasks, (
        "面板确认完成的点赞不应标为失败"
    )
    worker.start_like(room_ids={200})
    await asyncio.sleep(0)
    assert len(stub.likes) == 1

    # 手动任务入口：按账号与房间单独执行
    scheduler.workers.append(worker)
    stub.danmaku_sent.clear()
    await scheduler.run_tasks_now("danmaku", account="验收号", room_ids=[100])
    assert {room for room, _ in stub.danmaku_sent} == {100}

    # 顶部按账号触发仍走自动路由：直播中房间不发弹幕，未开播房间不点赞
    stub.danmaku_sent.clear()
    await scheduler.run_tasks_now("danmaku", account="验收号")
    assert {room for room, _ in stub.danmaku_sent} == {100}, (
        "账号级触发应跳过直播中房间"
    )
    worker.start_like(room_ids={100})
    assert 100 not in worker.like_tasks, "自动路由不应向未开播房间发起点赞"

    # 勾选多个房间从顶部触发：共用一次刷新，仍按自动路由只给未开播房间发弹幕
    stub.danmaku_sent.clear()
    following = stub.following_calls
    await scheduler.run_tasks_now("danmaku", account="验收号", room_ids=[100, 200])
    assert stub.following_calls == following + 1, "多房间应共用一次刷新"
    assert {room for room, _ in stub.danmaku_sent} == {100}, "勾选触发应跳过直播中房间"

    # 轮回模式：每轮各房间各发一条后再进入下一轮；顺序模式仍是每个房间连发完再下一个
    stub.medal_pages[1]["room_info"]["living_status"] = 0
    await worker.refresh()
    # 已发条数归零，使各段断言的条数可以预知
    worker.state.rooms[100].danmaku_sent = 0
    worker.state.rooms[200].danmaku_sent = 0
    stub.danmaku_sent.clear()
    await worker.run_danmaku(round_robin=True)
    assert [room for room, _ in stub.danmaku_sent] == [100, 200, 100, 200], (
        "轮回模式应按房间交替发送"
    )
    stub.danmaku_sent.clear()
    await worker.run_danmaku()
    assert [room for room, _ in stub.danmaku_sent] == [100, 100, 200, 200], (
        "顺序模式应每个房间连发完再下一个"
    )
    # 轮回模式下某房间发送失败只退出该房间的后续发送点，其余房间继续发完
    stub.fail_danmaku_rooms.add(100)
    stub.danmaku_sent.clear()
    await worker.run_danmaku(round_robin=True)
    assert [room for room, _ in stub.danmaku_sent] == [200, 200], (
        "轮回模式下单房间失败不应影响其他房间"
    )
    assert "sendDanmu" in worker.state.rooms[100].failed_tasks, (
        "发送失败的房间应标记弹幕失败"
    )
    stub.fail_danmaku_rooms.clear()
    # 轮回模式的弹幕经调度入口走轮回发送，顺序与手动入口仍按房间连发
    scheduler.settings.danmaku_mode = "round_robin"
    stub.danmaku_sent.clear()
    await scheduler._run_round({"danmaku"}, now=now)
    assert [room for room, _ in stub.danmaku_sent] == [100, 200, 100, 200], (
        "轮回模式应按轮回发送弹幕"
    )
    scheduler.settings.danmaku_mode = "sequential"
    stub.danmaku_sent.clear()
    await scheduler._run_round({"danmaku"}, now=now)
    assert [room for room, _ in stub.danmaku_sent] == [100, 100, 200, 200], (
        "顺序模式应按房间连发弹幕"
    )
    scheduler.settings.danmaku_mode = "manual"
    stub.medal_pages[1]["room_info"]["living_status"] = 1
    worker.state.rooms[200].danmaku_sent = 0

    # 操作列单行执行携带 manual：直播中房间也发弹幕，未开播房间也点赞
    stub.danmaku_sent.clear()
    await scheduler.run_tasks_now(
        "danmaku", account="验收号", room_ids=[200], manual=True
    )
    assert {room for room, _ in stub.danmaku_sent} == {200}, (
        "单行执行应向直播中房间发弹幕"
    )
    worker.start_like(room_ids={100}, manual=True)
    assert 100 in worker.like_tasks, "单行执行应向未开播房间发起点赞"
    await worker.like_tasks[100]
    assert (100, 42) in stub.likes

    # 开播状态主来源是 panel 的 living_status，关注页列表只上调不下调
    stub.following_live = [{"uid": 3003, "is_living": True}]
    worker.state.apply_panel_medal(
        {
            "room_info": {"room_id": 300, "living_status": 0},
            "medal": {"target_id": 3003},
        }
    )
    await worker._refresh_live_status()
    assert worker.state.rooms[300].live_status == 1, "关注页在播应上调为直播中"
    assert worker.state.rooms[200].live_status == 1, (
        "关注页未命中不应下调 panel 的直播中"
    )
    assert worker.state.rooms[100].live_status == 0, (
        "panel 未开播且关注页未命中应保持未开播"
    )

    # 点赞后不当场复检，独立任务延后拉面板；面板未计入只影响展示，不改判执行结果且当天不重试
    stub.drop_like_rooms.add(300)
    worker.start_like(room_ids={300})
    await worker.like_tasks[300]
    assert (300, 42) in stub.likes and worker.state.rooms[300].like_reported, (
        "点赞发出后应立即记为已上报"
    )
    await worker.status_tasks[300]
    assert not worker.state.rooms[300].tasks["like"].done, (
        "面板未确认时不应伪造成已完成"
    )
    assert "like" not in worker.state.rooms[300].failed_tasks, (
        "面板未计入不应把已发出的点赞改判为失败"
    )
    # 刷新任务状态是独立事件：只拉面板更新展示数据，不改变当天判定
    await worker.refresh_room_status(worker.state.rooms[300])
    assert worker.state.rooms[300].like_reported, "刷新状态不应改变当天不再点赞的判定"
    # 指定房间的手动刷新走任务状态事件，逐房间回填面板并输出主播当前信息
    worker.state.rooms[300].panel_checked = False
    await worker.refresh({300})
    assert worker.state.rooms[300].panel_checked, "指定房间刷新应回填任务面板"
    worker.start_like(room_ids={300})
    await asyncio.sleep(0)
    assert len([r for r, _ in stub.likes if r == 300]) == 1, "未确认的点赞当天不应重试"

    # 点赞请求报错同样只报错并记为已上报，当天不再重试
    worker.state.rooms[300].like_reported = False
    stub.fail_like_rooms.add(300)
    worker.start_like(room_ids={300})
    await worker.like_tasks[300]
    assert worker.state.rooms[300].like_reported, "请求失败的点赞也应记为已上报以免重试"
    assert 300 not in worker.status_tasks, "请求失败未发出点赞，不应登记刷新"
    worker.start_like(room_ids={300})
    await asyncio.sleep(0)
    assert len([r for r, _ in stub.likes if r == 300]) == 2, (
        "请求失败的点赞当天不应重试"
    )

    # 全灰牌子跳过所有任务：牌子状态由面板刷新写回，执行只读取工具掌握的状态，不再在执行前拉面板
    gray = worker.state.rooms[100]
    stub.gray_rooms.add(100)
    gray.is_lighted, gray.like_reported = True, False
    await worker.refresh_room_status(gray)
    assert not gray.is_lighted, "面板刷新应把全灰状态写回房间"
    stub.likes.clear()
    worker.start_like(room_ids={100}, manual=True)
    assert not stub.likes and not _like_running(worker, 100), "全灰应跳过点赞"
    assert all(r.room_id != 100 for r in worker.state.pending_rooms(worker.settings)), (
        "全灰牌子不应进入待做"
    )
    stub.gray_rooms.clear()
    await worker.refresh_room_status(gray)
    assert gray.is_lighted, "重新点亮后应恢复"

    # 储满的牌子默认只发弹幕：点赞与观看按设置开关；储满状态同样来自面板刷新，执行只读取工具掌握的状态
    full = worker.state.rooms[100]
    worker.settings = Settings(like_cd=0, danmaku_cd=0, danmaku_count=2)
    stub.full_rooms.add(100)
    stub.liked_rooms.discard(100)
    full.like_reported = False
    await worker.refresh_room_status(full)
    assert full.reach_free_limit, "面板刷新应写回储满状态"
    stub.likes.clear()
    worker.start_like(room_ids={100}, manual=True)
    assert not stub.likes and not _like_running(worker, 100), "储满的牌子默认不应点赞"
    stub.danmaku_sent.clear()
    await worker.run_danmaku(room_ids={100})
    assert {room for room, _ in stub.danmaku_sent} == {100}, "储满的牌子默认仍应发弹幕"
    worker.settings.storage_full_like = True
    liked_before = worker.state.stats.like_done
    worker.start_like(room_ids={100}, manual=True)
    await worker.like_tasks[100]
    assert (100, 42) in stub.likes, "开启后储满的牌子应点赞"
    assert worker.state.stats.like_done == liked_before + 1, "点赞上报成功应记一次完成"
    # 等本次点赞登记的状态刷新跑完，避免它重拉面板覆盖下一个用例手动设置的进度
    await worker.status_tasks[100]
    stub.full_rooms.clear()

    # 观看串行：同一时刻只保持一个会话，第一个房间面板完成后才轮到第二个
    stub.watched.clear()
    stub.beats_per_room = {100: 2, 200: 2}
    stub.beats.clear()
    worker.settings = Settings(like_cd=0, danmaku_cd=0, danmaku_count=1)
    worker.state.rooms[100].live_status = 1
    worker.state.rooms[100].reach_free_limit = False
    # 同一时刻只允许一个房间建立观看连接：前一个会话返回后下一个才开始，任何时刻活跃会话不超过一个
    active_sessions = []
    original_session = worker._watch_session

    async def traced_session(room, fixed_minutes):
        active_sessions.append(room.room_id)
        assert len(active_sessions) == 1, f"同时出现了多个观看会话: {active_sessions}"
        try:
            await original_session(room, fixed_minutes)
        finally:
            active_sessions.pop()

    worker._watch_session = traced_session
    watched_before = worker.state.stats.watch_done
    assert worker.ensure_watch(room_ids={100, 200}, manual=True) == 2
    await worker.watch_runner
    worker._watch_session = original_session
    order = [room for room, _ in stub.beats]
    assert order == [100, 100, 200, 200], f"应先看完一个房间再看下一个: {order}"
    assert worker.state.stats.watch_done == watched_before + 2, (
        "两个房间面板确认完成应各记一次"
    )
    assert not worker.watch_queue and worker.watch_current is None
    worker.state.rooms[100].live_status = 0

    # 心跳异常中断时保留剩余队列并暂停，下一次触发即使没有新排入也重新拉起串行任务继续观看
    stub.watched.clear()
    stub.beats.clear()
    stub.fail_beat_rooms.add(100)
    for room in worker.state.rooms.values():
        room.panel_checked, room.watch_done = False, False
    worker.state.rooms[100].live_status = 1
    assert worker.ensure_watch(room_ids={100, 200}, manual=True) == 2
    await worker.watch_runner
    assert "watchLive" in worker.state.rooms[100].failed_tasks, "异常中断应记为执行失败"
    assert [entry.room.room_id for entry in worker.watch_queue] == [200], (
        "异常中断后剩余房间应保留在队列"
    )
    assert worker.ensure_watch(room_ids={200}, manual=True) == 0
    await worker.watch_runner
    assert 200 in stub.watched and not worker.watch_queue, (
        "重新拉起后应接着观看剩余房间"
    )
    stub.fail_beat_rooms.clear()
    worker.state.rooms[100].live_status = 0

    # 观看顺序：按设置顺序插到队首且固定 150 分钟，开始时刻的命中窗口内只触发一次
    stub.watched.clear()
    for room in worker.state.rooms.values():
        room.panel_checked, room.watch_done = False, False
    worker.settings.watch_order_start, worker.settings.watch_order_rooms = (
        "00:00",
        [200, 100],
    )
    worker.queue_watch_order()
    queued = [(entry.room.room_id, entry.fixed_minutes) for entry in worker.watch_queue]
    # 已选 200、100 排在前面，排定时刻 12:00 到 24:00 可排 4 个，空余位置按亲密度补上 300
    assert queued == [(200, 150), (100, 150), (300, 150)], (
        f"观看顺序应按设置顺序固定时长并补排: {queued}"
    )
    await worker.watch_runner
    scheduler.settings.watch_order_start = "00:00"
    scheduler.settings.watch_order_rooms = [200, 100]
    scheduler.settings.watch_mode = "manual"
    noon = datetime.combine(datetime.now().date(), dtime(12, 0))
    assert not scheduler._watch_order_due(noon), "手动模式不应触发观看顺序"
    scheduler.settings.watch_mode = "scheduled"
    # 严格按时刻：开始时刻已过但轮询不在命中窗口内时不补做，窗口内只触发一次
    assert not scheduler._watch_order_due(noon), "错过的开始时刻不应补做"
    start = datetime.combine(datetime.now().date(), dtime(0, 0))
    assert scheduler._watch_order_due(start), "命中窗口内应触发"
    await scheduler._run_round(set(), now=start, watch_order=True)
    assert not scheduler._watch_order_due(start), "同一窗口只触发一次"

    # 距下一天不足一个固定时长时不开始观看，按整分钟判断：21:30:20 还有 149.67 分钟视为足额，21:30:40 不足
    for moment, expected in ((dtime(21, 30, 20), True), (dtime(21, 30, 40), False)):
        Clock.fixed = datetime.combine(date.today(), moment)
        assert worker._watch_startable() is expected, (
            f"{moment} 的观看可开始判断应为 {expected}"
        )
    Clock.fixed = datetime.combine(date.today(), dtime(12, 0))
    assert worker._past_new_day(date.today()) is False
    assert worker._past_new_day(date(2000, 1, 1)) is True

    # 未设置房间时按亲密度从高到低自动选取，数量按实际排定时刻到 24:00 能排下的为准
    stub.watched.clear()
    for room in worker.state.rooms.values():
        room.panel_checked, room.watch_done = False, False
    worker.state.rooms[100].intimacy = 500
    worker.state.rooms[200].intimacy = 1500
    worker.state.rooms[300].intimacy = 900
    worker.settings.watch_order_rooms = []
    Clock.fixed = datetime.combine(date.today(), dtime(21, 0))
    worker.queue_watch_order()
    assert [entry.room.room_id for entry in worker.watch_queue] == [200], (
        "21:00 起到 24:00 只能排 1 个，应选亲密度最高的"
    )
    await worker.watch_runner
    stub.watched.clear()
    for room in worker.state.rooms.values():
        room.panel_checked, room.watch_done = False, False
    Clock.fixed = datetime.combine(date.today(), dtime(12, 0))
    worker.queue_watch_order()
    assert [entry.room.room_id for entry in worker.watch_queue] == [200, 300, 100], (
        "应按亲密度从高到低选取"
    )
    await worker.watch_runner

    # 已选房间排在前面，空余位置按亲密度从高到低补排
    stub.watched.clear()
    for room in worker.state.rooms.values():
        room.panel_checked, room.watch_done = False, False
    worker.settings.watch_order_rooms = [100]
    worker.queue_watch_order()
    assert [entry.room.room_id for entry in worker.watch_queue] == [100, 200, 300], (
        "已选房间应排在前面，其余按亲密度补排"
    )
    await worker.watch_runner

    # 关闭自动补位后只看已选房间
    stub.watched.clear()
    for room in worker.state.rooms.values():
        room.panel_checked, room.watch_done = False, False
    worker.settings.watch_order_autofill = False
    worker.queue_watch_order()
    assert [entry.room.room_id for entry in worker.watch_queue] == [100], (
        "关闭补位后不应自动补排"
    )
    await worker.watch_runner

    # 已选房间超过到 24:00 能排下的数量时当场丢弃后面的，不挂到跨天；手动指定房间插到等待队列最前
    stub.watched.clear()
    for room in worker.state.rooms.values():
        room.panel_checked, room.watch_done = False, False
    worker.settings.watch_order_autofill = True
    worker.settings.watch_order_rooms = [300, 100, 200]
    Clock.fixed = datetime.combine(date.today(), dtime(21, 0))
    worker.queue_watch_order()
    assert [entry.room.room_id for entry in worker.watch_queue] == [300], (
        "21:00 起到 24:00 只能排 1 个，后面的房间应当场丢弃"
    )
    Clock.fixed = datetime.combine(date.today(), dtime(12, 0))
    assert worker.ensure_watch(room_ids={200}, manual=True) == 1
    assert [entry.room.room_id for entry in worker.watch_queue] == [200, 300], (
        "手动执行观看应插到等待队列最前"
    )
    await worker.watch_runner
    worker.settings = settings

    # 每日上限固定 10 条，已发条数以工具自己的记录为准，面板进度不参与执行判断，达到上限后不再发送
    worker.settings = Settings(like_cd=0, danmaku_cd=0, danmaku_count=2)
    room = worker.state.rooms[100]
    room.danmaku_sent = 8
    # 面板显示已完成也不影响执行，面板只用于展示结果
    room.tasks["sendDanmu"] = TaskProgress(done=True)
    stub.danmaku_sent.clear()
    await worker.run_danmaku(room_ids={100})
    assert len(stub.danmaku_sent) == 2 and room.danmaku_sent == 10, (
        "已发 8 条且每日上限 10 时应只补 2 条"
    )
    stub.danmaku_sent.clear()
    await worker.run_danmaku(room_ids={100})
    assert stub.danmaku_sent == [], "达到每日上限后不应再发"
    worker.settings = settings

    # 粉丝团表情按区间取该房间表情包序号：区间内可用表情与文字池一起随机，无权限与区间外的表情不进池
    stub.emoticons[100] = [
        {"emoticon_unique": "room_100_1", "perm": 0},
        {"emoticon_unique": "room_100_2", "perm": 1},
        {"emoticon_unique": "room_100_3"},
        {"emoticon_unique": "room_100_4", "perm": 1},
    ]
    worker.settings = Settings(
        like_cd=0,
        danmaku_cd=0,
        danmaku_count=20,
        danmaku_pool=[],
        danmaku_emote_range=[2, 3],
    )
    # 面板上限高于固定每日上限 10 条时仍只发 10 条
    room.danmaku_sent = 0
    stub.danmaku_sent.clear()
    stub.emote_calls = 0
    await worker.run_danmaku(room_ids={100}, manual=True)
    sent = [content for _, content in stub.danmaku_sent]
    assert len(sent) == 10 and {c.msg for c in sent} == {"room_100_2", "room_100_3"}, (
        sent
    )
    assert all(c.emote for c in sent), "粉丝团表情应按大表情协议发送"
    assert stub.emote_calls == 1, "同一房间同日应只拉取一次表情包"

    # 表情拉取失败时退回文字池，失败结果不缓存以便下轮重试
    worker.emotes.clear()
    worker.settings = Settings(
        like_cd=0,
        danmaku_cd=0,
        danmaku_count=2,
        danmaku_pool=["[花]"],
        danmaku_emote_range=[1, 1],
    )
    room.danmaku_sent = 0
    stub.fail_emote_rooms.add(100)
    stub.danmaku_sent.clear()
    await worker.run_danmaku(room_ids={100}, manual=True)
    assert [c.msg for _, c in stub.danmaku_sent] == ["[花]", "[花]"], (
        "表情拉取失败应退回文字池"
    )
    assert 100 not in worker.emotes, "拉取失败不应写入缓存"
    stub.fail_emote_rooms.clear()

    # 区间内没有可用表情且文字池为空时无从取词，跳过该房间
    worker.settings = Settings(
        like_cd=0,
        danmaku_cd=0,
        danmaku_count=2,
        danmaku_pool=[],
        danmaku_emote_range=[9, 12],
    )
    room.danmaku_sent = 0
    stub.danmaku_sent.clear()
    await worker.run_danmaku(room_ids={100}, manual=True)
    assert stub.danmaku_sent == [], "区间内无可用表情且文字池为空时应跳过"
    worker.settings = settings

    # 同日缓存恢复：开播状态不随缓存恢复，bootstrap 跳过登录验证但仍重拉 panel 与关注页
    cached = AccountWorker("验收号", "ak", None, settings)
    cached.api = stub
    assert cached.restore_cache(
        {
            "uid": 42,
            "name": "验收号",
            "stats": {"danmaku_sent": 3, "danmaku_done": 1, "watch_done": 4},
            "rooms": [
                {
                    "room_id": 200,
                    "anchor_id": 2002,
                    "live_status": 2,
                    "light_source": 1,
                }
            ],
        }
    )
    assert (
        cached.state.stats.danmaku_sent == 3 and cached.state.stats.watch_done == 4
    ), "同日缓存应恢复当日执行次数"
    assert cached.state.rooms[200].live_status == 0, "缓存恢复不应沿用开播状态"
    assert cached.state.medals[200].light_source == 1, "同日恢复应同步牌子状态"
    logins, following = stub.login_calls, stub.following_calls
    await cached.bootstrap()
    assert stub.login_calls == logins, "缓存恢复后不应再登录验证"
    assert stub.following_calls == following + 1, "缓存恢复后仍应拉取关注页开播列表"
    assert cached.state.rooms[200].live_status == 1, "开播状态应由重拉的 panel 得到"

    # 跨天缓存只剩 medals 段：状态表重建时沿用牌子状态，全灰房间建表即被剔除
    fresh = AccountWorker("验收号", "ak", None, settings)
    assert not fresh.restore_cache(
        None, {"200": {"is_lighted": False, "light_source": 1}}
    )
    assert not fresh.state.rooms and not fresh.state.medals[200].is_lighted
    fresh.state.apply_panel_medal(
        {
            "room_info": {"room_id": 200, "living_status": 1},
            "medal": {"target_id": 2002},
        }
    )
    assert not fresh.state.rooms[200].is_lighted, "跨天建表应沿用缓存的牌子状态"
    assert fresh.state.pending_rooms(settings) == [], "跨天后全灰房间仍应被剔除"

    # 状态表变更只标脏不写盘，flush_state 写盘成功后才清脏；缓存路径指到临时目录避免碰真实文件
    with tempfile.TemporaryDirectory() as tmp_dir:
        original_path = state_cache.STATE_PATH
        state_cache.STATE_PATH = Path(tmp_dir) / "state.json"
        try:
            scheduler.mark_dirty()
            assert scheduler._dirty and not state_cache.STATE_PATH.exists()
            scheduler.flush_state()
            assert not scheduler._dirty and state_cache.STATE_PATH.exists()
            saved = json.loads(state_cache.STATE_PATH.read_text(encoding="utf-8"))
            accounts = saved["today"]["accounts"]
            assert saved["today"]["day"] == date.today().isoformat(), "当日段应带日期"
            assert "验收号" in [item["name"] for item in accounts.values()]
            assert all("stats" in item for item in accounts.values()), (
                "执行次数应随缓存落盘"
            )
            assert saved["medals"], "牌子状态应随缓存落盘"
            assert all(
                "is_lighted" in medal
                for item in saved["medals"].values()
                for medal in item.values()
            )
            # 跨天后读取：当日段整体丢弃，账号 uid 与昵称随建表重新获取，牌子状态保留
            saved["today"]["day"] = "2000-01-01"
            state_cache.STATE_PATH.write_text(
                json.dumps(saved, ensure_ascii=False), encoding="utf-8"
            )
            accounts, medals = state_cache.load_state()
            assert accounts == {}, "跨天后当日段应整段丢弃"
            assert medals, "跨天后牌子状态应保留"
        finally:
            state_cache.STATE_PATH = original_path

    # 关注页开播列表在播优先排列：逐页拉取，遇到首个未开播项即止且只返回在播项，不再请求第三页
    pages = {
        1: {
            "data": {
                "list": [{"uid": 1, "is_living": True}, {"uid": 2, "is_living": True}]
            }
        },
        2: {
            "data": {
                "list": [{"uid": 3, "is_living": True}, {"uid": 4, "is_living": False}]
            }
        },
        3: {"data": {"list": [{"uid": 5, "is_living": True}]}},
    }
    asked: list[int] = []

    async def fake_request(method, url, params=None):
        asked.append(params["page"])
        return pages.get(params["page"], {"data": {"list": []}})

    api = BiliApi("verify", None)
    api._request = fake_request
    api._signed = lambda params: params
    items = await api.get_my_following_live()
    assert [item["uid"] for item in items] == [1, 2, 3] and asked == [1, 2], (
        f"开播列表应拉到首个未开播项为止: {asked}"
    )
    # 第一页就出现未开播项时立即停止，不返回未开播项也不翻页
    pages[1] = {
        "data": {
            "list": [{"uid": 9, "is_living": False}, {"uid": 1, "is_living": True}]
        }
    }
    asked.clear()
    assert await api.get_my_following_live() == [] and asked == [1], (
        "首页遇到未开播项应停止翻页"
    )

    # 跨天清理：前一天的房间、统计、触发记录与观看排队清空，执行中的点赞任务被终止
    # 以调度层的日期标记判断，同一天重复调用不再清理，跨天后才清空
    worker.queue_watch_order()
    assert worker.watch_queue, "跨天前应有观看排队"
    pending = asyncio.create_task(asyncio.sleep(60))
    worker.like_tasks[100] = pending
    scheduler._fired["danmaku"] = {"2000-01-01 04:00"}
    scheduler.on_new_day()
    assert worker.state.rooms and worker.watch_queue, "同一天重复调用不应清理"
    scheduler._day = date(2000, 1, 1)
    for w in scheduler.workers:
        w._day = date(2000, 1, 1)
    scheduler.on_new_day()
    assert not worker.state.rooms and not worker.watch_queue and not scheduler._fired, (
        "跨天应清空房间、排队与触发记录"
    )
    assert worker.state.stats.danmaku_sent == 0, "跨天后统计应归零"
    await asyncio.sleep(0)
    assert pending.cancelled(), "跨天应终止执行中的点赞任务"

    print("verify scheduler: OK")


asyncio.run(main())
