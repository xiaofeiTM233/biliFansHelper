# src/api.py
import asyncio
import hashlib
import json
import random
import time
import uuid
from collections.abc import AsyncGenerator
from dataclasses import dataclass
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


class BiliApiError(Exception):
    def __init__(self, code: int, msg: str):
        self.code = code
        self.msg = msg

    def __str__(self) -> str:
        return f"code={self.code} {self.msg}"


class HeartbeatSignUnavailable(Exception):
    pass


# 通用表情包的包名，直播间表情包里其余包都算该房间的粉丝团表情
COMMON_EMOTE_PACKAGES = frozenset({"通用表情", "emoji"})
# 关注页开播列表一次最多拉取的页数，正常遇到未开播项或空页提前结束
FOLLOWING_MAX_PAGES = 20


@dataclass(frozen=True)
class Danmaku:
    # 弹幕内容：文字直接作为 msg；粉丝团表情走大表情协议，msg 填 emoticon_unique 并附带 dm_type
    msg: str
    emote: bool = False


def app_sign(params: dict) -> dict:
    # APP 签名：参数按键排序 urlencode 后拼接 APPSEC 取 md5 小写
    sorted_params = dict(sorted(params.items()))
    sign = hashlib.md5((urlencode(sorted_params) + APPSEC).encode()).hexdigest()
    return {**sorted_params, "sign": sign}


class HeartbeatSession:
    # 单房间观看会话：入口包返回的动态参数与心跳推进状态，会话内标识保持不变

    def __init__(
        self,
        room_id: int,
        anchor_id: int,
        parent_id: int,
        area_id: int,
        up_session: str = "",
        buvid: str = "",
    ):
        self.room_id = room_id
        self.anchor_id = anchor_id
        self.parent_id = parent_id
        self.area_id = area_id
        self.up_session = up_session
        # 标识格式对齐 App：uuid 为标准 UUID 串，buvid 为 XU 前缀加 35 位大写十六进制；未指定时随机生成
        self.uuid = str(uuid.uuid4())
        self.buvid = buvid or "XU" + "".join(random.choices("0123456789ABCDEF", k=35))
        # gu_id 与 buvid 同值；没有真实 up_session 时按真机抓包用 -99998 占位
        self.gu_id = self.buvid
        self.up_session = up_session or "-99998"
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
        self.seq_id += 1
        # timestamp 是上一包确认过的时间边界，不含本包时长；App 在发包后才把 watch_time 累进基准，
        # 否则 timestamp+watch_time 整段落在未来，服务端返 1012002 time check failed
        self.timestamp = self.entry_timestamp + self.accumulated
        self.accumulated += self.watch_time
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
        # 设备标识按账号派生保持稳定，与 App 的 BiliConfig.getBuvid 同为设备级常量；互动类接口缺 Buvid 头会返 -352
        self.buvid = "XU" + hashlib.sha1(access_key.encode()).hexdigest()[:35].upper()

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
                    headers={**APP_HEADERS, "Buvid": self.buvid, **(headers or {})},
                ) as resp:
                    text = await resp.text()
                try:
                    payload = json.loads(text)
                except ValueError:
                    # 风控拦截或网关异常会返回空体或 HTML，按可重试错误处理，耗尽次数后再抛出
                    if attempt < tries:
                        await asyncio.sleep(1)
                        continue
                    raise BiliApiError(
                        resp.status, f"非 JSON 响应: {text[:80]!r}"
                    ) from None
                if not isinstance(payload, dict):
                    raise BiliApiError(resp.status, f"响应格式异常: {text[:80]!r}")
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

    def _danmaku_body(self, room_id: int, content: Danmaku) -> dict:
        # 凭证在 URL 签名，弹幕内容在 body；大表情需要 dm_type 标识，服务端按 emoticon_unique 识别
        body = {
            "cid": room_id,
            "msg": content.msg,
            "rnd": int(time.time()),
            "color": "16777215",
            "fontsize": "25",
        }
        if content.emote:
            body["dm_type"] = "1"
        return body

    async def send_danmaku(self, room_id: int, content: Danmaku, retry: Danmaku) -> str:
        # code 0 但 message 非空属软拦截，换池内另一条重发
        url = f"{LIVE_API}/xlive/app-room/v1/dM/sendmsg"
        payload = await self._request(
            "POST",
            url,
            params=self._signed({}),
            data=self._danmaku_body(room_id, content),
        )
        if payload.get("message"):
            await asyncio.sleep(3)
            payload = await self._request(
                "POST",
                url,
                params=self._signed({}),
                data=self._danmaku_body(room_id, retry),
            )
        return json.loads(payload["data"]["mode_info"]["extra"])["content"]

    async def like_interact_v3(self, room_id: int, anchor_id: int, uid: int, click_time: int = 30) -> None:
        # App 形态：签名后的业务与公共参数放 POST 表单体，设备标识走 Buvid 头；缺 Buvid 头服务端返 -352 鉴权无效
        url = f"{LIVE_API}/xlive/app-ucenter/v1/like_info_v3/like/likeReportV3"
        form = self._signed(
            {"click_time": click_time, "room_id": room_id, "anchor_id": anchor_id, "uid": uid}
        )
        await self._request("POST", url, data=form)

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

    async def get_my_following_live(self) -> list[dict]:
        # App 关注页开播列表：在播主播排在前面，之后是未开播的关注主播
        # 逐页拉取，遇到首个未开播项即止，不再拉后面的页；空页与页数上限兼作异常接口下的终点
        url = f"{LIVE_API}/xlive/app-interface/v2/index/myFollowing"
        items: list[dict] = []
        for page in range(1, FOLLOWING_MAX_PAGES + 1):
            params = self._signed({"network": "wifi", "page": page})
            payload = await self._request("GET", url, params=params)
            batch = (payload.get("data") or {}).get("list") or []
            for item in batch:
                if not isinstance(item, dict) or not item.get("is_living"):
                    return items
                items.append(item)
            if not batch:
                break
        return items

    async def get_room_emoticons(self, room_id: int) -> list[dict]:
        # 直播间表情包：web 接口对 APP 签名同样放行，platform 取 pc 以得到按包分组的列表结构
        # 通用包与无权限包跳过，其余包内表情按顺序拼成该房间的粉丝团表情列表
        url = f"{LIVE_API}/xlive/web-ucenter/v2/emoticon/GetEmoticons"
        params = self._signed({"platform": "pc", "room_id": room_id})
        payload = await self._request("GET", url, params=params)
        packages = (payload.get("data") or {}).get("data")
        emoticons: list[dict] = []
        for pkg in packages if isinstance(packages, list) else []:
            if pkg.get("pkg_name") in COMMON_EMOTE_PACKAGES or pkg.get("pkg_perm") == 0:
                continue
            emoticons.extend(pkg.get("emoticons") or [])
        return emoticons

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
            # 占位字段按真机抓包取值，见 live_hb_test 报告 3.4：缺失字段用 -99998，App 侧为 undefined 的字段填字面量
            "up_level": "-99998",
            "jump_from": "99998",
            "gu_id": session.gu_id,
            "play_type": "undefined",
            "play_url": "",
            "s_time": "0",
            "data_behavior_id": "-99998",
            "data_source_id": "-99998",
            "up_session": session.up_session,
            "visit_id": "undefined",
            "watch_status": "undefined",
            "click_id": "-99998",
            "session_id": "-99998",
            "player_type": "1",
            "client_ts": str(int(time.time())),
        }
        # 心跳包与入口包一样由 Ktor 公共参数插件注入凭证并对全部表单字段计算 APP sign
        form["client_sign"] = client_sign(form, session.secret_rule)
        form = self._signed(form)
        payload = await self._request("POST", url, data=form)
        data = payload.get("data") or {}
        # 响应 timestamp 重新锚定下一包的时间基准，与 App 发包后 this.i = timestamp + watch_time 的语义一致
        if data.get("timestamp"):
            session.entry_timestamp = int(data["timestamp"])
            session.accumulated = 0
        return data
