# scripts/verify_api_sign.py
import asyncio
import hashlib
import json
import sys
import time
import uuid
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.api import (
    BiliApi,
    HeartbeatSession,
    HeartbeatSignUnavailable,
    app_sign,
    client_sign,
)

# APP 签名：排序 urlencode + APPSEC 的 md5，输出 32 位小写 hex
signed = app_sign({"ts": 1700000000, "access_key": "demo", "appkey": "demo"})
assert set(signed.keys()) >= {"ts", "access_key", "appkey", "sign"}, (
    "签名输出缺少 sign 字段"
)
assert len(signed["sign"]) == 32 and signed["sign"] == signed["sign"].lower(), (
    "sign 应为 32 位小写"
)

# 心跳动态签名：rule [3,7,2,6,8] 等价于 sha512→sha3_512→sha384→sha3_384→blake2b 固定链
sample = {"platform": "android", "uuid": "abc", "room_id": "407149"}
expect = json.dumps(sample, separators=(",", ":"))
for algo in ["sha512", "sha3_512", "sha384", "sha3_384", "blake2b"]:
    expect = hashlib.new(algo, expect.encode()).hexdigest()
assert client_sign(sample, [3, 7, 2, 6, 8]) == expect, "动态规则链与固定链输出不一致"

# 规则 10 为 ripemd160、11 为 whirlpool，与 libcrypto_c.so 的 shared_hash_compute 跳转表一致
sample_text = json.dumps(sample, separators=(",", ":")).encode()
assert client_sign(sample, [10]) == hashlib.new("ripemd160", sample_text).hexdigest(), (
    "10 号规则应为 ripemd160"
)
from src.crypto import whirlpool_hex

whirlpool_of_empty = "19fa61d75522a4669b44e39c1d2e1726c530232130d407f89afee0964997f7a73e83be698b288febcf88e3e03c4f0757ea8964e59b63d93708b138cc42a66eb3"
assert whirlpool_hex(b"") == whirlpool_of_empty, "whirlpool 实现应匹配 ISO 官方向量"
assert client_sign(sample, [11]) == whirlpool_hex(sample_text), (
    "11 号规则应为 whirlpool"
)

# 越界规则号仍应抛出降级异常
try:
    client_sign(sample, [12])
    raise AssertionError("越界规则号未抛降级异常")
except HeartbeatSignUnavailable:
    pass

# 请求形态：打桩 _request 截获表单，校验点赞与心跳入口包的字段
captured = []


async def fake_request(
    self, method, url, *, params=None, data=None, tries=3, headers=None
):
    captured.append(
        (method, url, dict(params or {}), dict(data or {}), dict(headers or {}))
    )
    if url.endswith("mobileEntry"):
        return {
            "code": 0,
            "data": {
                "secret_key": "k",
                "secret_rule": [1],
                "heartbeat_interval": 300,
                "timestamp": 1,
            },
        }
    if url.endswith("mobileHeartBeat"):
        return {"code": 0, "data": {"timestamp": 5000, "secret_key": "k2"}}
    return {"code": 0, "data": {}}


BiliApi._request = fake_request
api = BiliApi("ak-demo", None)
asyncio.run(api.like_interact_v3(100, 2002, 42))
method, url, query, form, _ = captured[-1]
assert method == "POST" and url.endswith("/like/likeReportV3"), "点赞接口地址不符"
# 点赞按 App 形态：签名后的业务与公共参数放表单体，查询串为空
assert not query, "点赞参数应放表单体而非查询串"
assert {
    "click_time",
    "room_id",
    "anchor_id",
    "uid",
    "access_key",
    "appkey",
    "sign",
    "device",
} <= set(form), "点赞表单应含业务字段、登录凭证、APP sign 与公共参数"
signed_fields = {k: v for k, v in form.items() if k != "sign"}
assert form["sign"] == app_sign(signed_fields)["sign"], (
    "点赞 APP sign 应覆盖全部表单字段"
)
# 设备标识按账号派生且格式与 App 一致
assert len(api.buvid) == 37 and api.buvid.startswith("XU"), "buvid 应为 XU 前缀的 37 位"
assert api.buvid == BiliApi("ak-demo", None).buvid, "同一账号的 buvid 应稳定"

session = HeartbeatSession(100, 2002, 6, 283)
asyncio.run(api.mobile_entry(session))
method, url, _, form, _ = captured[-1]
assert method == "POST" and url.endswith("/heartbeat/mobileEntry"), "入口包地址不符"
assert {"access_key", "actionKey", "appkey", "ts", "sign"} <= set(form), (
    "入口包应带登录凭证与 APP sign"
)
assert "client_sign" not in form and form["seq_id"] == "0", (
    "入口包不带 client_sign 且 seq_id 为 0"
)
assert session.secret_key == "k" and session.heartbeat_interval == 300, (
    "入口返回未回填会话"
)
# 会话标识格式与 App 一致：uuid 为标准 UUID 串，buvid 为 XU 前缀加 35 位大写十六进制
assert str(uuid.UUID(session.uuid)) == session.uuid, "会话 uuid 应为标准 UUID 串"
assert len(session.buvid) == 37 and session.buvid.startswith("XU"), (
    "会话 buvid 应为 XU 前缀的 37 位"
)
assert set(session.buvid[2:]) <= set("0123456789ABCDEF"), "会话 buvid 应为大写十六进制"

# 心跳包：业务字段 + client_sign + 公共参数与 APP sign 全部进表单体，与 App 的 Ktor 公共参数插件一致
asyncio.run(api.mobile_heart_beat(session))
method, url, params, form, _ = captured[-1]
assert method == "POST" and url.endswith("/heartbeat/mobileHeartBeat"), "心跳包地址不符"
assert not params, "心跳包公共参数应进表单体而非查询串"
assert {
    "client_sign",
    "sign",
    "access_key",
    "appkey",
    "ts",
    "actionKey",
    "device",
} <= set(form), "心跳包应带 client_sign、登录凭证、APP sign 与公共参数"
signed_fields = {k: v for k, v in form.items() if k != "sign"}
assert form["sign"] == app_sign(signed_fields)["sign"], (
    "心跳包 APP sign 应覆盖全部表单字段"
)
assert form["seq_id"] == "1" and form["secret_key"] == "k", (
    "心跳包 seq 从 1 起且携带入口返回的 secret_key"
)
# 响应 timestamp 重新锚定下一包的时间基准
assert session.entry_timestamp == 5000 and session.accumulated == 0, (
    "心跳响应应重新锚定 timestamp"
)
# 回归：timestamp 必须是上一包确认过的时间边界，不含本包 watch_time，否则 60s 一包时整段落在未来返 1012002
session.entry_timestamp = 1000
session.heartbeat_interval = 60
session.last_beat_ts = int(time.time()) - 60
session.next_beat()
assert session.watch_time == 60 and session.timestamp == 1000, (
    "第一包 timestamp 应等于入口时间基准而非加上本包时长"
)
assert session.accumulated == 60, "发包后基准才累进本包时长"
session.next_beat()
assert session.timestamp == 1060 and session.watch_time == 0, (
    "第二包 timestamp 应为上一包边界加上一包时长"
)

print("verify api sign: OK")
