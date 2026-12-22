# src/api.py
import asyncio
import hashlib
import json
import time
from typing import Any, AsyncGenerator, Optional
from urllib.parse import urlencode

import aiohttp

APPKEY = "4409e2ce8ffd12b8"
APPSEC = "59b43e04ad6965f34319062b478f83dd"

APP_HEADERS = {
    "User-Agent": "Mozilla/5.0 BiliDroid/6.73.1 (bbcallen@gmail.com) os/android model/Mi 10 Pro mobi_app/android build/6731100 channel/xiaomi innerVer/6731110 osVer/12 network/2",
}

LIVE_API = "https://api.live.bilibili.com"
LIVE_TRACE_API = "https://live-trace.bilibili.com"
APP_API = "https://app.bilibili.com"


class BiliApiError(Exception):
    def __init__(self, code: int, msg: str):
        self.code = code
        self.msg = msg

    def __str__(self) -> str:
        return f"code={self.code} {self.msg}"


class HeartbeatSignUnavailable(Exception):
    pass


def app_sign(params: dict) -> dict:
    # APP 签名：参数按键排序 urlencode 后拼接 APPSEC 取 md5 小写
    sorted_params = dict(sorted(params.items()))
    sign = hashlib.md5((urlencode(sorted_params) + APPSEC).encode()).hexdigest()
    return {**sorted_params, "sign": sign}


# 心跳签名 12 规则表；10 号算法未逆向到，遇到含 10 的 secret_rule 直接降级
_HEARTBEAT_RULES = [
    "sha224", "sha256", "sha384", "sha512",
    "sha3_224", "sha3_256", "sha3_384", "sha3_512",
    "blake2b", "blake2s",
    None,
    "whirlpool",
]


def client_sign(data: dict, secret_rule: list[int]) -> str:
    # 心跳签名：表单字段 JSON 序列化后按 secret_rule 链式哈希，小写 hex 不加盐
    text = json.dumps(data, separators=(",", ":"))
    for rule in secret_rule:
        algo = _HEARTBEAT_RULES[rule]
        if algo is None:
            raise HeartbeatSignUnavailable(f"secret_rule 含未实现的 10 号规则: {secret_rule}")
        try:
            text = hashlib.new(algo, text.encode()).hexdigest()
        except ValueError as e:
            # whirlpool 依赖 OpenSSL 支持，缺失时与 10 号同等降级
            raise HeartbeatSignUnavailable(f"哈希算法不可用: {algo}") from e
    return text


class BiliApi:
    def __init__(self, access_key: str, session: aiohttp.ClientSession, uid: int = 0):
        self.access_key = access_key
        self.session = session
        self.uid = uid

    async def _request(self, method: str, url: str, *, params: Optional[dict] = None,
                       data: Optional[dict] = None, tries: int = 3) -> dict:
        for attempt in range(1, tries + 1):
            try:
                async with self.session.request(method, url, params=params, data=data,
                                                headers=APP_HEADERS) as resp:
                    payload = await resp.json(content_type=None)
                if payload.get("code") != 0:
                    raise BiliApiError(payload["code"], payload.get("message", ""))
                return payload.get("data") or {}
            except (aiohttp.ClientError, asyncio.TimeoutError):
                if attempt == tries:
                    raise
                await asyncio.sleep(1)
            except BiliApiError as e:
                # -504 为服务端网关超时可重试，其余业务错误直接抛出
                if e.code == -504 and attempt < tries:
                    await asyncio.sleep(1)
                    continue
                raise
        return {}

    def _signed(self, params: dict) -> dict:
        # 全接口统一带 ts 与登录凭证后签名
        return app_sign({
            "access_key": self.access_key,
            "actionKey": "appkey",
            "appkey": APPKEY,
            "ts": int(time.time()),
            **params,
        })

    # ---------- 查询类 ----------

    async def login_verify(self) -> dict:
        url = f"{APP_API}/x/v2/account/mine"
        return await self._request("GET", url, params=self._signed({}))

    async def get_fans_medals(self) -> AsyncGenerator[dict, None]:
        # panel 分页拉全；首页 special_list 为佩戴中牌子，与列表一并产出避免遗漏
        url = f"{LIVE_API}/xlive/app-ucenter/v1/fansMedal/panel"
        page = 1
        first = True
        while True:
            data = await self._request("GET", url, params=self._signed({"page": page, "page_size": 50}))
            if first and data.get("special_list"):
                for item in data["special_list"]:
                    yield item
            first = False
            items = data.get("list") or []
            for item in items:
                yield item
            if not items:
                break
            page += 1

    async def get_activated_medal_info(self, room_id: int, target_id: int) -> dict:
        # 任务面板：有粉丝牌即可查，与佩戴状态无关；APP 签名直调
        url = f"{LIVE_API}/xlive/app-ucenter/v1/fansMedal/GetActivatedMedalInfo"
        params = self._signed({
            "build": 7000000,
            "mobi_app": "android",
            "platform": "android",
            "room_id": room_id,
            "scene": "club",
            "target_id": target_id,
        })
        return await self._request("GET", url, params=params)

    async def get_info_by_room(self, room_id: int) -> dict:
        # 房间详情：心跳会话的分区与 up_session 来源
        url = f"{LIVE_API}/xlive/app-room/v1/index/getInfoByRoom"
        params = self._signed({"room_id": room_id, "jump_from": 30000})
        return await self._request("GET", url, params=params)
