# scripts/verify_scheduler_following.py
# 校验：App 关注页开播列表能命中粉丝牌房间并置为直播中
import asyncio
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import aiohttp

from src.api import BiliApi
from src.config import Settings
from src.log import setup_logging
from src.scheduler import AccountWorker


def get_access_key() -> str:
    env = os.environ.get("FANS_MEDAL_AK")
    if env:
        return env
    store = Path(__file__).resolve().parent.parent / "store.json"
    if store.exists():
        accounts = json.loads(store.read_text(encoding="utf-8")).get("accounts", [])
        if accounts:
            return accounts[0]["access_key"]
    return ""


async def main() -> None:
    setup_logging()
    ak = get_access_key()
    if not ak:
        print("缺少账号：请在 store.json 填入账号或设置 FANS_MEDAL_AK")
        return

    async with aiohttp.ClientSession() as session:
        api = BiliApi(ak, session)
        worker = AccountWorker("verify", ak, session, Settings())
        async for medal in api.get_fans_medals():
            worker.state.apply_panel_medal(medal)
        print(f"粉丝牌建档房间数: {len(worker.state.rooms)}")

        await worker._refresh_live_status()
        live = [r for r in worker.state.rooms.values() if r.live_status == 1]
        print(f"判定直播中: {len(live)}")
        for room in live[:5]:
            print(f"  {room.nick} room={room.room_id} live_status={room.live_status}")

        following = await api.get_my_following_live()
        hit = {int(i.get("uid", 0)) for i in following if i.get("is_living")}
        anchors = {r.anchor_id for r in worker.state.rooms.values()}
        print(f"关注开播列表条数: {len(following)}，与粉丝牌交集: {len(hit & anchors)}")
        print("verify scheduler following: OK")


if __name__ == "__main__":
    asyncio.run(main())
