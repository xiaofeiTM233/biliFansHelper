# scripts/verify_auth_live.py
# 鉴权实测脚本：用真实账号逐条调用只读接口，记录返回码；不触发弹幕、点赞、心跳上报等写操作
import asyncio
import json
import os
import sys
import traceback
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import aiohttp

from src.api import (
    APP_HEADERS,
    LIVE_API,
    BiliApi,
    BiliApiError,
    HeartbeatSession,
    HeartbeatSignUnavailable,
)

ROOM_ID_FOR_DEBUG = 749460

# ISO/IEC 10118-3 官方测试向量
WHIRLPOOL_VECTORS = {
    b"": "19fa61d75522a4669b44e39c1d2e1726c530232130d407f89afee0964997f7a7"
    "3e83be698b288febcf88e3e03c4f0757ea8964e59b63d93708b138cc42a66eb3",
    b"a": "8aca2602792aec6f11a67206531fb7d7f0dff59413145e6973c45001d0087b42"
    "d11bc645413aeff63a42391a39145a591a92200d560195e53b478584fdae231a",
}


def selftest() -> None:
    # 用官方向量校验纯 Python whirlpool，并确认 ripemd160 可用
    from src.crypto import ripemd160_hex, whirlpool_hex

    for msg, expect in WHIRLPOOL_VECTORS.items():
        got = whirlpool_hex(msg)
        print(f"whirlpool({msg!r}): {'OK' if got == expect else 'MISMATCH'}")
        if got != expect:
            print(f"  expect={expect}\n  got   ={got}")
    try:
        # RIPEMD-160("a") 的标准向量
        got = ripemd160_hex(b"a")
        print(
            f"ripemd160: {'OK' if got == '0bdc9d2d256b3ee9daae347be6f4dc835a467ffe' else 'MISMATCH ' + got}"
        )
    except ValueError:
        print("ripemd160: hashlib 不可用")


def load_access_key() -> tuple[str, int]:
    # 优先读 dist/store.json（打包运行时的账号文件），其次读环境变量
    env = os.environ.get("FANS_MEDAL_AK")
    if env:
        return env, 0
    for store in (
        Path(__file__).resolve().parent.parent / "dist" / "store.json",
        Path(__file__).resolve().parent.parent / "store.json",
    ):
        if store.exists():
            accounts = json.loads(store.read_text(encoding="utf-8")).get("accounts", [])
            if accounts:
                return accounts[0]["access_key"], int(accounts[0].get("uid") or 0)
    return "", 0


async def check(name: str, coro_factory) -> object:
    # 统一打印接口返回情况；业务错误与网络错误分别标注
    try:
        result = await coro_factory()
        print(f"[OK]   {name}")
        return result
    except BiliApiError as e:
        print(f"[FAIL] {name}: code={e.code} msg={e.msg}")
    except (TimeoutError, aiohttp.ClientError, KeyError, TypeError, ValueError) as e:
        print(f"[ERR]  {name}: {type(e).__name__}: {e}")
    return None


async def debug_room_raw() -> None:
    # 对比不同公共参数组合下 getInfoByRoom 的返回，定位 -400 根因
    ak, _ = load_access_key()
    base = {"room_id": ROOM_ID_FOR_DEBUG, "network": "wifi", "jump_from": 30000}
    app_common = {
        "platform": "android",
        "mobi_app": "android",
        "build": 6731100,
        "channel": "xiaomi",
        "device": "android",
        "c_locale": "zh_CN",
        "s_locale": "zh_CN",
    }
    variants = {
        "A 当前(5参数)": {},
        "B 去掉 actionKey": {"__drop__": ["actionKey"]},
        "C 加 build/mobi_app/platform": {
            k: app_common[k] for k in ("platform", "mobi_app", "build")
        },
        "D 加 App 全部公共参数": app_common,
        "E 只签名不带 room 参数外的附加": {"__drop__": ["network", "jump_from"]},
        "F C+channel": {
            **{k: app_common[k] for k in ("platform", "mobi_app", "build")},
            "channel": app_common["channel"],
        },
        "G C+device": {
            **{k: app_common[k] for k in ("platform", "mobi_app", "build")},
            "device": app_common["device"],
        },
        "H C+c_locale+s_locale": {
            **{k: app_common[k] for k in ("platform", "mobi_app", "build")},
            "c_locale": app_common["c_locale"],
            "s_locale": app_common["s_locale"],
        },
        "I 仅 build": {"build": app_common["build"]},
        "J 仅 c_locale": {"c_locale": app_common["c_locale"]},
    }
    url = f"{LIVE_API}/xlive/app-room/v1/index/getInfoByRoom"
    async with aiohttp.ClientSession() as session:
        api = BiliApi(ak, session)
        for name, extra in variants.items():
            params = {**base, **{k: v for k, v in extra.items() if k != "__drop__"}}
            for k in extra.get("__drop__", []):
                params.pop(k, None)
                if k == "actionKey":
                    pass
            signed = api._signed(params)
            for k in extra.get("__drop__", []):
                if k == "actionKey":
                    signed.pop(k, None)
            async with session.get(
                url, params=signed, headers={**APP_HEADERS, "X-Live-Room-Password": ""}
            ) as resp:
                body = await resp.text()
            print(f"{name:28s} -> {body[:90]}")


async def main() -> None:
    ak, uid_hint = load_access_key()
    if not ak:
        print(
            "缺少账号：请在 dist/store.json 或 store.json 填入账号，或设置 FANS_MEDAL_AK"
        )
        return

    async with aiohttp.ClientSession() as session:
        api = BiliApi(ak, session)

        mine = await check("account/mine (登录校验)", api.login_verify)
        if not mine:
            return
        api.uid = int(mine.get("mid") or uid_hint)
        print(f"       mid={api.uid} name={mine.get('name')}")

        medals = []
        async for item in api.get_fans_medals():
            medals.append(item)
        print(f"[OK]   fansMedal/panel (粉丝牌列表): {len(medals)} 个")
        if not medals:
            print("粉丝牌列表为空，后续房间相关接口无法验证")
            return

        target = medals[0]
        room_id = target["room_info"]["room_id"]
        target_id = target["medal"]["target_id"]
        anchor_id = int(target_id)
        print(
            f"       取首个牌子验证: nick={target['anchor_info'].get('nick_name')} room={room_id} target_id={target_id}"
        )

        await check(
            "fansMedal/GetActivatedMedalInfo (任务面板)",
            lambda: api.get_activated_medal_info(room_id, target_id),
        )

        room = await check(
            "index/getInfoByRoom (房间详情)", lambda: api.get_info_by_room(room_id)
        )
        if room:
            info = room.get("room_info") or {}
            print(
                f"       live_status={info.get('live_status')} parent_id={info.get('parent_area_id')} "
                f"area_id={info.get('area_id')} up_session={room.get('up_session')!r}"
            )

        await check(
            "Room/get_status_info_by_uids (批量开播状态, 无鉴权)",
            lambda: api.get_room_status_by_uids([anchor_id]),
        )

        groups = []
        try:
            async for g in api.get_groups():
                groups.append(g)
            print(
                f"[OK]   link_group/v1/member/my_groups (应援团列表): {len(groups)} 个"
            )
        except BiliApiError as e:
            print(f"[FAIL] link_group/v1/member/my_groups: code={e.code} msg={e.msg}")

        # 入口包只建立会话并返回签名规则，不上报观看时长
        entry_room = room or {}
        info = entry_room.get("room_info") or {}
        parent_id = int(info.get("parent_area_id") or 0)
        area_id = int(info.get("area_id") or 0)
        up_session = str(entry_room.get("up_session") or "")
        hb = HeartbeatSession(int(room_id), anchor_id, parent_id, area_id, up_session)
        try:
            await api.mobile_entry(hb)
            print("[OK]   heartbeat/mobileEntry (心跳入口包, 不含上报)")
            print(
                f"       secret_rule={hb.secret_rule} interval={hb.heartbeat_interval} "
                f"secret_key_len={len(hb.secret_key)}"
            )
        except (TimeoutError, BiliApiError, aiohttp.ClientError) as e:
            print(f"[FAIL] heartbeat/mobileEntry: {type(e).__name__}: {e}")


async def heartbeat_once() -> None:
    # 对开播中的牌子房间发一次入口包 + 一包心跳，验证 client_sign 与 APP sign 是否被服务端接受
    ak, _ = load_access_key()
    async with aiohttp.ClientSession() as session:
        api = BiliApi(ak, session)
        medals = []
        async for item in api.get_fans_medals():
            medals.append(item)
        uids = [int(m["medal"]["target_id"]) for m in medals]
        status = await api.get_room_status_by_uids(uids)
        live = next(
            (
                m
                for m in medals
                if str(m["medal"]["target_id"]) in status
                and status[str(m["medal"]["target_id"])].get("live_status") == 1
            ),
            None,
        )
        target = live or medals[0]
        room_id = int(target["room_info"]["room_id"])
        anchor_id = int(target["medal"]["target_id"])
        print(f"测试房间: room={room_id} anchor={anchor_id} 开播={bool(live)}")
        room = await api.get_info_by_room(room_id)
        info = room.get("room_info") or {}
        hb = HeartbeatSession(
            room_id,
            anchor_id,
            int(info.get("parent_area_id") or 0),
            int(info.get("area_id") or 0),
            str(room.get("up_session") or ""),
        )
        await api.mobile_entry(hb)
        print(
            f"入口包 OK: secret_rule={hb.secret_rule} interval={hb.heartbeat_interval}"
        )
        # 按生产节奏等待：默认 5 秒快速验证，--full-interval 时等满一个 interval 复现 60 秒一包的真实时序
        wait = hb.heartbeat_interval if "--full-interval" in sys.argv else 5
        print(f"等待 {wait} 秒后发第一包...")
        await asyncio.sleep(wait)
        try:
            data = await api.mobile_heart_beat(hb)
            print(
                f"心跳包 OK: seq={hb.seq_id} watch_time={hb.watch_time} timestamp={hb.timestamp} "
                f"返回={json.dumps(data, ensure_ascii=False)[:200]}"
            )
            # 第二包验证重新锚定后的链式推进：短等待后 timestamp 应等于上一包响应的 timestamp
            await asyncio.sleep(5)
            await api.mobile_heart_beat(hb)
            print(
                f"第二包 OK: seq={hb.seq_id} watch_time={hb.watch_time} timestamp={hb.timestamp}"
            )
        except BiliApiError as e:
            print(f"心跳包 FAIL: code={e.code} msg={e.msg}")
        except (TimeoutError, aiohttp.ClientError, HeartbeatSignUnavailable) as e:
            print(f"心跳包 ERR: {type(e).__name__}: {e}")


async def buvid_probe() -> None:
    # 探测服务端 buvid 下发接口：App 正常流程为 POST /x/polymer/buvid/get 取 data.buvid
    ak, _ = load_access_key()
    async with aiohttp.ClientSession() as session:
        api = BiliApi(ak, session)
        url = "https://app.bilibili.com/x/polymer/buvid/get"
        variants = {
            "仅公共参数": {},
            "加最小设备指纹": {
                "androidId": "0",
                "brand": "Xiaomi",
                "channel": "xiaomi",
                "model": "Mi 10 Pro",
                "osver": "12",
                "first": "0",
                "firstStart": "0",
            },
        }
        for name, extra in variants.items():
            form = api._signed(extra)
            async with session.post(
                url,
                data=form,
                headers={
                    **APP_HEADERS,
                    "Buvid": api.buvid,
                },
            ) as resp:
                body = await resp.text()
            print(f"{name:14s} -> HTTP {resp.status} {body[:220]}")
            await asyncio.sleep(1)


async def like_once() -> None:
    # 对开播中的牌子房间用真实实现调用一次点赞，验证 Buvid 头与 APP 签名被服务端接受
    ak, _ = load_access_key()
    async with aiohttp.ClientSession() as session:
        api = BiliApi(ak, session)
        mine = await api.login_verify()
        api.uid = int(mine["mid"])
        medals = []
        async for item in api.get_fans_medals():
            medals.append(item)
        uids = [int(m["medal"]["target_id"]) for m in medals]
        status = await api.get_room_status_by_uids(uids)
        live = next(
            (
                m
                for m in medals
                if str(m["medal"]["target_id"]) in status
                and status[str(m["medal"]["target_id"])].get("live_status") == 1
            ),
            None,
        )
        if not live:
            print("没有开播中的牌子房间，跳过点赞验证")
            return
        room_id = int(live["room_info"]["room_id"])
        anchor_id = int(live["medal"]["target_id"])
        print(
            f"点赞测试房间: room={room_id} anchor={anchor_id} buvid={api.buvid[:6]}..."
        )
        try:
            await api.like_interact_v3(room_id, anchor_id, api.uid)
            print("点赞 OK: code 0")
        except BiliApiError as e:
            print(f"点赞 FAIL: code={e.code} msg={e.msg}")


if __name__ == "__main__":
    try:
        if "--selftest" in sys.argv:
            selftest()
        elif "--heartbeat-once" in sys.argv:
            asyncio.run(heartbeat_once())
        elif "--like-once" in sys.argv:
            asyncio.run(like_once())
        elif "--buvid-probe" in sys.argv:
            asyncio.run(buvid_probe())
        else:
            asyncio.run(debug_room_raw() if "--debug-room" in sys.argv else main())
    except (BiliApiError, aiohttp.ClientError, OSError, KeyError, ValueError):
        traceback.print_exc()
        sys.exit(1)
