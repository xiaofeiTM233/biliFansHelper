# src/api.py
import asyncio
import hashlib
import json
from typing import Any, Optional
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
        return app_sign({
            "access_key": self.access_key,
            "actionKey": "appkey",
            "appkey": APPKEY,
            **params,
        })
