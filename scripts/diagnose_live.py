# scripts/diagnose_live.py
# 一次性诊断：对房间详情与点赞接口逐个变体各发 1 条请求，只打印返回码与信息，不输出凭证
import asyncio
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import aiohttp

from src.api import APP_HEADERS, APPKEY, LIKE_HEADERS, LIVE_API, BiliApi, app_sign

BASE_DIR = Path(__file__).resolve().parent.parent
ROOM_ID = 407149
ANCHOR_ID = 19525533


def load_account() -> str:
    # 打包运行后账号存在 exe 同目录，诊断时优先读 dist 下的 store.json
    for store in (BASE_DIR / "dist" / "store.json", BASE_DIR / "store.json"):
        if not store.exists():
            continue
        accounts = json.loads(store.read_text(encoding="utf-8")).get("accounts", [])
        if accounts:
            return accounts[0]["access_key"]
    raise SystemExit("缺少账号：请在 store.json 填入账号")


def signed(access_key: str, params: dict) -> dict:
    return app_sign(
        {
            "access_key": access_key,
            "actionKey": "appkey",
            "appkey": APPKEY,
            "ts": int(time.time()),
            **params,
        }
    )


async def call(
    session, label: str, method: str, url: str, *, params=None, headers=None
) -> None:
    async with session.request(method, url, params=params, headers=headers) as resp:
        try:
            payload = await resp.json(content_type=None)
        except (aiohttp.ClientError, TimeoutError, ValueError):
            payload = {}
        print(
            f"{label}: http={resp.status} code={payload.get('code')} message={payload.get('message')}"
        )


async def main() -> None:
    access_key = load_account()
    room_url = f"{LIVE_API}/xlive/app-room/v1/index/getInfoByRoom"
    like_url = f"{LIVE_API}/xlive/app-ucenter/v1/like_info_v3/like/likeReportV3"
    async with aiohttp.ClientSession() as session:
        api = BiliApi(access_key, session)
        mine = await api.login_verify()
        uid = int(mine.get("mid") or 0)
        print(f"账号校验: uid={uid} name={mine.get('name')}")

        room_base = {"room_id": ROOM_ID, "jump_from": 30000}
        await call(
            session,
            "房间详情 A1 签名不带 network",
            "GET",
            room_url,
            params=signed(access_key, room_base),
            headers=dict(APP_HEADERS),
        )
        await call(
            session,
            "房间详情 A2 签名带 network",
            "GET",
            room_url,
            params=signed(access_key, {**room_base, "network": "wifi"}),
            headers=dict(APP_HEADERS),
        )
        await call(
            session,
            "房间详情 A3 签名带 network 和空密码头",
            "GET",
            room_url,
            params=signed(access_key, {**room_base, "network": "wifi"}),
            headers={**APP_HEADERS, "X-Live-Room-Password": ""},
        )
        await call(
            session,
            "房间详情 A4 只带 access_key",
            "GET",
            room_url,
            params={"access_key": access_key, **room_base, "network": "wifi"},
            headers=dict(APP_HEADERS),
        )
        await call(
            session,
            "房间详情 A5 签名带公共参数",
            "GET",
            room_url,
            params=signed(
                access_key,
                {
                    **room_base,
                    "network": "wifi",
                    "build": 7000000,
                    "mobi_app": "android",
                    "platform": "android",
                },
            ),
            headers=dict(APP_HEADERS),
        )

        like_base = {
            "access_key": access_key,
            "room_id": ROOM_ID,
            "anchor_id": ANCHOR_ID,
            "uid": uid,
        }
        like_headers = {**LIKE_HEADERS, "x-bili-mid": str(uid)}
        await call(
            session,
            "点赞 B1 click_time=30",
            "POST",
            like_url,
            params={**like_base, "click_time": 30},
            headers=like_headers,
        )
        await call(
            session,
            "点赞 B2 click_time=300",
            "POST",
            like_url,
            params={**like_base, "click_time": 300},
            headers=like_headers,
        )


if __name__ == "__main__":
    asyncio.run(main())
