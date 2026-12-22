# scripts/verify_api_sign.py
import hashlib
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.api import HeartbeatSignUnavailable, app_sign, client_sign

# APP 签名：排序 urlencode + APPSEC 的 md5，输出 32 位小写 hex
signed = app_sign({"ts": 1700000000, "access_key": "demo", "appkey": "demo"})
assert set(signed.keys()) >= {"ts", "access_key", "appkey", "sign"}, "签名输出缺少 sign 字段"
assert len(signed["sign"]) == 32 and signed["sign"] == signed["sign"].lower(), "sign 应为 32 位小写"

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

print("verify api sign: OK")
