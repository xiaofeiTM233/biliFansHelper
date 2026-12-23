# scripts/verify_api_sign.py
import asyncio
import hashlib
import json
import sys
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

# 规则 10 未实现，应抛出降级异常
try:
    client_sign(sample, [10])
    raise AssertionError("含 10 号规则未抛降级异常")
except HeartbeatSignUnavailable:
    pass

# 请求形态：打桩 _request 截获表单，校验点赞与心跳入口包的字段
captured = []


async def fake_request(
    self, method, url, *, params=None, data=None, tries=3, headers=None
):
    captured.append((method, url, dict(data or {}), dict(headers or {})))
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
    return {"code": 0, "data": {}}


BiliApi._request = fake_request
api = BiliApi("ak-demo", None)
asyncio.run(api.like_interact_v3(100, 2002, 42, "{{SECRET_wscq4fot}}"))
method, url, form, headers = captured[-1]
assert method == "POST" and url.endswith("/like/likeReportV3"), "点赞接口地址不符"
# 与 test_like.py 一致：单次上报 300 个赞，uid 传自己的 mid，不带 ts
assert form["click_time"] == 300 and form["uid"] == 42 and form["anchor_id"] == 2002, (
    "点赞表单与 test_like.py 不一致"
)
assert "ts" not in form and form["access_key"] == "ak-demo", (
    "点赞请求字段与 test_like.py 不一致"
)
unsigned = {key: value for key, value in form.items() if key != "sign"}
assert form["sign"] == app_sign(unsigned)["sign"], "点赞 sign 与表单不符"
assert (
    headers["x-bili-mid"] == "42" and headers["Cookie"] == "buvid3={{SECRET_wscq4fot}}"
), "点赞应带 x-bili-mid 与 buvid3 cookie"
asyncio.run(api.like_interact_v3(100, 2002, 42))
assert "Cookie" not in captured[-1][3], "无 buvid3 时不带 Cookie"

session = HeartbeatSession(100, 2002, 6, 283)
asyncio.run(api.mobile_entry(session))
method, url, form, _ = captured[-1]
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

print("verify api sign: OK")
