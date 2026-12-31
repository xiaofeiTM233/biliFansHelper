# scripts/verify_api_live.py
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
        mine = await api.login_verify()
        print(f"登录成功: mid={mine.get('mid')} name={mine.get('name')}")
        api.uid = mine["mid"]

        medal = None
        async for item in api.get_fans_medals():
            medal = item
            break
        assert medal, "粉丝牌列表为空"
        room_id = medal["room_info"]["room_id"]
        target_id = medal["medal"]["target_id"]
        print(
            f"首个粉丝牌: {medal['anchor_info']['nick_name']} room={room_id} target={target_id}"
        )
        print(f"panel anchor_info 键: {sorted(medal['anchor_info'].keys())}")

        panel = await api.get_activated_medal_info(room_id, target_id)
        print(
            f"任务面板: {panel.get('name')} 亲密度 {panel.get('intimacy')}/{panel.get('next_intimacy')} "
            f"免费亲密度已满={panel.get('reach_free_intimacy_limit')}"
        )
        for task in panel.get("task_info", []):
            print(
                f"  任务 {task.get('jump_type')}: {task.get('sub_title')} done={task.get('is_done')}"
            )

        room = await api.get_info_by_room(room_id)
        info = room["room_info"]
        print(
            f"房间详情: area_id={info.get('area_id')} parent_area_id={info.get('parent_area_id')} "
            f"live_status={info.get('live_status')} up_session={info.get('up_session', '')[:40]}"
        )
        print("verify api live: OK")


if __name__ == "__main__":
    asyncio.run(main())
