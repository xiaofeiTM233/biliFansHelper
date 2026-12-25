# scripts/verify_api_my_following.py
# 接口实测脚本：需要真实账号，从 store.json 读取或设置 FANS_MEDAL_AK 环境变量
import asyncio
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import aiohttp

from src.api import BiliApi
from src.log import setup_logging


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
        rooms = await api.get_my_following_live()
        print(f"关注开播数量: {len(rooms)}")
        for room in rooms[:5]:
            print(
                f"  {room.get('uname')} uid={room.get('uid')} room={room.get('room_id')} "
                f"is_living={room.get('is_living')} area={room.get('area_name')} "
                f"cover={(room.get('cover') or '')[:60]}"
            )
        print("verify api my_following: OK")


if __name__ == "__main__":
    asyncio.run(main())
