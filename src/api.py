# src/api.py
import asyncio
import hashlib
import json
import random
import string
import time
import uuid
from collections.abc import AsyncGenerator
from urllib.parse import urlencode

import aiohttp

from .crypto import ripemd160_hex, whirlpool_hex

APPKEY = "4409e2ce8ffd12b8"
APPSEC = "59b43e04ad6965f34319062b478f83dd"

# App 拦截器 addCommonParam 注入的公共参数；getInfoByRoom 等接口对 device/build 做必需校验
APP_COMMON = {
    "platform": "android",
    "mobi_app": "android",
    "build": 6731100,
    "channel": "xiaomi",
    "device": "android",
    "c_locale": "zh_CN",
    "s_locale": "zh_CN",
}

APP_HEADERS = {
    "User-Agent": "Mozilla/5.0 BiliDroid/6.73.1 (bbcallen@gmail.com) os/android model/Mi 10 Pro mobi_app/android build/6731100 channel/xiaomi innerVer/6731110 osVer/12 network/2",
}

LIVE_API = "https://api.live.bilibili.com"
LIVE_TRACE_API = "https://live-trace.bilibili.com"
APP_API = "https://app.bilibili.com"
VC_API = "https://api.vc.bilibili.com"

# 点赞沿用实测可用的 PC 客户端请求头
LIKE_HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) bilibili_pc/1.17.6 Chrome/108.0.5359.215 Electron/22.3.27 Safari/537.36 build/1001017008",
}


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


def random_string(length: int) -> str:
    return "".join(random.choices(string.ascii_letters + string.digits, k=length))


class HeartbeatSession:
    # 单房间观看会话：入口包返回的动态参数与心跳推进状态，会话内标识保持不变

    def __init__(
        self,
        room_id: int,
        anchor_id: int,
        parent_id: int,
        area_id: int,
        up_session: str = "",
    ):
        self.room_id = room_id
        self.anchor_id = anchor_id
        self.parent_id = parent_id
        self.area_id = area_id
        self.up_session = up_session
        # 标识格式对齐 App：uuid 为标准 UUID 串，buvid 为 XU 前缀加 35 位大写十六进制
        self.uuid = str(uuid.uuid4())
        self.buvid = "XU" + "".join(random.choices("0123456789ABCDEF", k=35))
        self.gu_id = random_string(43)
        self.visit_id = random_string(32)
        self.click_id = random_string(43)
        # 旧接口惯例值，服务端仅校验存在性
        self.up_level = "40"
        # 入口包回填
        self.secret_key = ""
        self.secret_rule: list[int] = []
        self.heartbeat_interval = 60
        self.entry_timestamp = 0
        self.seq_id = 0
        self.watch_time = 0
        self.accumulated = 0
        self.last_beat_ts = 0

    def next_beat(self) -> None:
        # seq 递增；watch_time 取距上一包的真实秒数并夹到 interval，禁止虚报
        now = int(time.time())
        delta = now - self.last_beat_ts if self.last_beat_ts else 0
        self.watch_time = min(delta, self.heartbeat_interval)
        self.accumulated += self.watch_time
        self.seq_id += 1
        # timestamp 链式推进：入口返回值 + 会话累计上报时长
        self.timestamp = self.entry_timestamp + self.accumulated
        self.last_beat_ts = now


# 心跳签名 12 规则表，顺序对应 libcrypto_c.so 中 shared_hash_compute 的跳转表
_HEARTBEAT_RULES = [
    "sha224",
    "sha256",
    "sha384",
    "sha512",
    "sha3_224",
    "sha3_256",
    "sha3_384",
    "sha3_512",
    "blake2b",
    "blake2s",
    ripemd160_hex,
    whirlpool_hex,
]


def _rule_digest(rule: int, data: bytes) -> str:
    # 10 号 ripemd160 与 11 号 whirlpool 走纯 Python 实现，其余交给 hashlib
    algo = _HEARTBEAT_RULES[rule]
    if callable(algo):
        return algo(data)
    return hashlib.new(algo, data).hexdigest()


def client_sign(data: dict, secret_rule: list[int]) -> str:
    # 心跳签名：表单字段 JSON 序列化后按 secret_rule 链式哈希，小写 hex 不加盐
    text = json.dumps(data, separators=(",", ":")).encode()
    for rule in secret_rule:
        try:
            text = _rule_digest(rule, text).encode()
        except (IndexError, ValueError) as e:
            raise HeartbeatSignUnavailable(f"规则 {rule} 不可用: {secret_rule}") from e
    return text.decode()


class BiliApi:
    def __init__(self, access_key: str, session: aiohttp.ClientSession, uid: int = 0):
        self.access_key = access_key
        self.session = session
        self.uid = uid

    async def _request(
        self,
        method: str,
        url: str,
        *,
        params: dict | None = None,
        data: dict | None = None,
        tries: int = 3,
        headers: dict | None = None,
    ) -> dict:
        # 返回完整 payload（含 message），弹幕类接口需要靠 message 判断软拦截
        for attempt in range(1, tries + 1):
            try:
                async with self.session.request(
                    method,
                    url,
                    params=params,
                    data=data,
                    headers={**APP_HEADERS, **(headers or {})},
                ) as resp:
                    payload = await resp.json(content_type=None)
                if payload.get("code") != 0:
                    raise BiliApiError(payload["code"], payload.get("message", ""))
                return payload
            except (TimeoutError, aiohttp.ClientError):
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
        # 公共参数与登录凭证合并后签名；调用方传入的同名参数覆盖默认值
        return app_sign(
            {
                **APP_COMMON,
                "access_key": self.access_key,
                "actionKey": "appkey",
                "appkey": APPKEY,
                "ts": int(time.time()),
                **params,
            }
        )

    # ---------- 执行类 ----------

    async def send_danmaku(self, room_id: int, msg: str) -> str:
        # 凭证在 URL 签名，弹幕内容在 body；code 0 但 message 非空属软拦截，重发保底文案
        url = f"{LIVE_API}/xlive/app-room/v1/dM/sendmsg"
        params = self._signed({})
        body = {
            "cid": room_id,
            "msg": msg,
            "rnd": int(time.time()),
            "color": "16777215",
            "fontsize": "25",
        }
        payload = await self._request("POST", url, params=params, data=body)
        if payload.get("message"):
            body["msg"] = "111"
            await asyncio.sleep(3)
            payload = await self._request(
                "POST", url, params=self._signed({}), data=body
            )
        return json.loads(payload["data"]["mode_info"]["extra"])["content"]

    async def like_interact_v3(self, room_id: int, anchor_id: int, uid: int) -> None:
        # 点赞不用 App 的 POST 表单签名形式（实测被风控返 -352），沿用 web 风格：参数放查询串、仅 access_key 不签名，
        # 请求头为 PC 客户端 UA 与 x-bili-mid；-352 为鉴权通过后的风控拦截，由账号风控等级决定而非凭证错误
        url = f"{LIVE_API}/xlive/app-ucenter/v1/like_info_v3/like/likeReportV3"
        params = {
            "access_key": self.access_key,
            "click_time": 300,
            "room_id": room_id,
            "anchor_id": anchor_id,
            "uid": uid,
        }
        headers = {**LIKE_HEADERS, "x-bili-mid": str(uid)}
        await self._request("POST", url, params=params, headers=headers)

    async def wear_medal(self, medal_id: int) -> None:
        url = f"{LIVE_API}/xlive/app-ucenter/v1/fansMedal/wear"
        data = self._signed(
            {
                "medal_id": medal_id,
                "platform": "android",
                "type": "1",
                "version": "0",
            }
        )
        await self._request("POST", url, data=data)

    async def do_sign(self) -> dict:
        url = f"{LIVE_API}/rc/v1/Sign/doSign"
        payload = await self._request("GET", url, params=self._signed({}))
        return payload.get("data") or {}

    async def get_groups(self) -> AsyncGenerator[dict, None]:
        # 应援团列表；web 域名但凭证走同一套 APP 签名
        url = f"{VC_API}/link_group/v1/member/my_groups"
        payload = await self._request(
            "GET", url, params=self._signed({"build": 0, "mobi_app": "web"})
        )
        for group in (payload.get("data") or {}).get("list") or []:
            yield group

    async def sign_in_group(self, group_id: int, owner_id: int) -> dict:
        url = f"{VC_API}/link_setting/v1/link_setting/sign_in"
        params = self._signed({"group_id": group_id, "owner_id": owner_id})
        payload = await self._request("GET", url, params=params)
        return payload.get("data") or {}

    # ---------- 查询类 ----------

    async def login_verify(self) -> dict:
        url = f"{APP_API}/x/v2/account/mine"
        payload = await self._request("GET", url, params=self._signed({}))
        return payload.get("data") or {}

    async def get_fans_medals(self) -> AsyncGenerator[dict, None]:
        # panel 分页拉全；首页 special_list 为佩戴中牌子，与列表一并产出避免遗漏
        url = f"{LIVE_API}/xlive/app-ucenter/v1/fansMedal/panel"
        page = 1
        first = True
        while True:
            payload = await self._request(
                "GET", url, params=self._signed({"page": page, "page_size": 50})
            )
            data = payload.get("data") or {}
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

    async def get_room_status_by_uids(self, uids: list[int]) -> dict:
        # 批量开播状态：web 接口无鉴权，uids[] 重复参数；返回以 uid 为键的字典
        url = f"{LIVE_API}/room/v1/Room/get_status_info_by_uids"
        params = [("uids[]", str(uid)) for uid in uids]
        payload = await self._request("GET", url, params=params)
        return payload.get("data") or {}

    async def get_activated_medal_info(self, room_id: int, target_id: int) -> dict:
        # 任务面板：有粉丝牌即可查，与佩戴状态无关；APP 签名直调
        url = f"{LIVE_API}/xlive/app-ucenter/v1/fansMedal/GetActivatedMedalInfo"
        params = self._signed(
            {
                "build": 7000000,
                "mobi_app": "android",
                "platform": "android",
                "room_id": room_id,
                "scene": "club",
                "target_id": target_id,
            }
        )
        payload = await self._request("GET", url, params=params)
        return payload.get("data") or {}

    async def get_info_by_room(self, room_id: int) -> dict:
        # 房间详情：心跳会话的分区与 up_session 来源；network 参数与密码请求头按 App 的 getInfoByRoom 定义携带
        url = f"{LIVE_API}/xlive/app-room/v1/index/getInfoByRoom"
        params = self._signed(
            {"room_id": room_id, "network": "wifi", "jump_from": 30000}
        )
        payload = await self._request(
            "GET", url, params=params, headers={"X-Live-Room-Password": ""}
        )
        return payload.get("data") or {}

    # ---------- 心跳链路 ----------

    async def mobile_entry(self, session: "HeartbeatSession") -> None:
        # 入口包不带 client_sign（签名规则由本包返回），但与其他接口一样带登录凭证与 APP sign；seq_id 固定 0
        url = f"{LIVE_TRACE_API}/xlive/data-interface/v1/heartbeat/mobileEntry"
        form = {
            "platform": "android",
            "uuid": session.uuid,
            "buvid": session.buvid,
            "seq_id": "0",
            "room_id": str(session.room_id),
            "parent_id": str(session.parent_id),
            "area_id": str(session.area_id),
            "client_ts": str(int(time.time())),
            "is_patch": "0",
            "up_id": str(session.anchor_id),
        }
        payload = await self._request("POST", url, data=self._signed(form))
        data = payload.get("data") or {}
        session.secret_key = data.get("secret_key", "")
        session.secret_rule = data.get("secret_rule", [])
        # 旧版本未返回 interval 时按旧默认 300
        session.heartbeat_interval = int(data.get("heartbeat_interval") or 300)
        session.entry_timestamp = int(data.get("timestamp") or int(time.time()))
        session.last_beat_ts = int(time.time())

    async def mobile_heart_beat(self, session: "HeartbeatSession") -> dict:
        # 心跳包：业务字段 + client_sign（对业务字段链式哈希）+ 带签名的登录凭证
        url = f"{LIVE_TRACE_API}/xlive/data-interface/v1/heartbeat/mobileHeartBeat"
        session.next_beat()
        form = {
            "platform": "android",
            "uuid": session.uuid,
            "buvid": session.buvid,
            "seq_id": str(session.seq_id),
            "room_id": str(session.room_id),
            "parent_id": str(session.parent_id),
            "area_id": str(session.area_id),
            "timestamp": str(session.timestamp),
            "secret_key": session.secret_key,
            "watch_time": str(session.watch_time),
            "up_id": str(session.anchor_id),
            "up_level": session.up_level,
            "jump_from": "30000",
            "gu_id": session.gu_id,
            "play_type": "1",
            "play_url": "",
            "s_time": "0",
            "data_behavior_id": "",
            "data_source_id": "",
            "up_session": session.up_session,
            "visit_id": session.visit_id,
            # 屏幕状态 JSON 的 urlencode 形式：{"pk_id":0,"screen_status":1}
            "watch_status": "%7B%22pk_id%22%3A0%2C%22screen_status%22%3A1%7D",
            "click_id": session.click_id,
            "session_id": "",
            "player_type": "1",
            "client_ts": str(int(time.time())),
        }
        # 心跳包与入口包一样由 Ktor 公共参数插件注入凭证并对全部表单字段计算 APP sign
        form["client_sign"] = client_sign(form, session.secret_rule)
        form = self._signed(form)
        payload = await self._request("POST", url, data=form)
        data = payload.get("data") or {}
        # App 以每包响应的 timestamp 重新锚定，下一包 timestamp = 服务端时间 + watch_time，避免客户端时钟漂移
        if data.get("timestamp"):
            session.entry_timestamp = int(data["timestamp"])
            session.accumulated = 0
        return data
