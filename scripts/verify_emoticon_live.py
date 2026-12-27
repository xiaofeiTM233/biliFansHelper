# scripts/verify_emoticon_live.py
# 接口实测脚本：只读拉取直播间表情包结构，不发送任何弹幕；需要真实账号，从 store.json 读取
import asyncio
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import aiohttp

from src.api import LIVE_API, BiliApi, BiliApiError
from src.log import setup_logging


async def dump_room(api: BiliApi, room_id: int, platform: str) -> None:
    url = f"{LIVE_API}/xlive/web-ucenter/v2/emoticon/GetEmoticons"
    params = api._signed({"platform": platform, "room_id": room_id})
    try:
        payload = await api._request("GET", url, params=params)
    except BiliApiError as e:
        print(f"platform={platform} 请求失败: {e}")
        return
    data = payload.get("data") or {}
    print(f"platform={platform} data 键: {sorted(data.keys())}")
    packages = data.get("data")
    if not isinstance(packages, list):
        print(f"platform={platform} data.data 不是列表: {type(packages).__name__}")
        print(json.dumps(packages, ensure_ascii=False)[:600])
        return
    for index, pkg in enumerate(packages):
        emoticons = pkg.get("emoticons") or []
        print(
            f"  包[{index}] pkg_name={pkg.get('pkg_name')!r} pkg_type={pkg.get('pkg_type')} pkg_perm={pkg.get('pkg_perm')} 数量={len(emoticons)}"
        )
        print(f"       包级键: {sorted(pkg.keys())}")
        for pos, emo in enumerate(emoticons[:40], start=1):
            print(
                f"       {pos:>2}. emoji={emo.get('emoji')!r} unique={emo.get('emoticon_unique')!r} perm={emo.get('perm')}"
                f" identity={emo.get('identity')} level={emo.get('unlock_need_level')} gift={emo.get('unlock_need_gift')}"
                f" in_player={emo.get('in_player_area')} bulge={emo.get('bulge_display')} size={emo.get('width')}x{emo.get('height')}"
            )
        if len(emoticons) > 40:
            print(f"       ... 共 {len(emoticons)} 个，仅列出前 40 个")


async def main() -> None:
    setup_logging()
    store = Path(__file__).resolve().parent.parent / "store.json"
    accounts = (
        json.loads(store.read_text(encoding="utf-8")).get("accounts", [])
        if store.exists()
        else []
    )
    if not accounts:
        print("缺少账号：请在 store.json 填入账号")
        return
    access_key = accounts[0]["access_key"]
    async with aiohttp.ClientSession() as session:
        api = BiliApi(access_key, session)
        mine = await api.login_verify()
        print(f"登录成功: mid={mine.get('mid')} name={mine.get('name')}")
        room_ids: list[int] = []
        async for medal in api.get_fans_medals():
            room_id = (medal.get("room_info") or {}).get("room_id")
            if room_id and room_id not in room_ids:
                room_ids.append(room_id)
            if len(room_ids) >= 3:
                break
        print(f"取样房间: {room_ids}")
        for room_id in room_ids:
            print(f"房间 {room_id}:")
            for platform in ("pc", "android"):
                await dump_room(api, room_id, platform)


if __name__ == "__main__":
    asyncio.run(main())
