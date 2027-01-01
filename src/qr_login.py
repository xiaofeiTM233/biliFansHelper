# src/qr_login.py
import base64
import hashlib
import io
import time
import urllib.parse
from typing import Any

import aiohttp
import segno

TV_APPKEY = "4409e2ce8ffd12b8"
TV_APPSEC = "59b43e04ad6965f34319062b478f83dd"
TV_UA = "Mozilla/5.0 BiliDroid/7.76.0 (bbcallen@gmail.com)"
AUTH_CODE_URL = "https://passport.bilibili.com/x/passport-tv-login/qrcode/auth_code"
POLL_URL = "https://passport.bilibili.com/x/passport-tv-login/qrcode/poll"


def _sign_tv_params(params: dict[str, str]) -> dict[str, str]:
    signed = dict(params)
    signed["appkey"] = TV_APPKEY
    signed["ts"] = str(int(time.time()))
    query = urllib.parse.urlencode(sorted(signed.items()))
    signed["sign"] = hashlib.md5((query + TV_APPSEC).encode("utf-8")).hexdigest()
    return signed


def _make_svg_data_url(text: str) -> str:
    qr = segno.make(text, error="L")
    buf = io.BytesIO()
    qr.save(buf, kind="svg", scale=6, border=2, xmldecl=False)
    b64 = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/svg+xml;base64,{b64}"


async def start_qr_login(session: aiohttp.ClientSession) -> dict[str, str]:
    form = _sign_tv_params({"local_id": "0"})
    async with session.post(
        AUTH_CODE_URL,
        data=form,
        headers={"User-Agent": TV_UA},
        timeout=aiohttp.ClientTimeout(total=15),
    ) as resp:
        data: dict[str, Any] = await resp.json(content_type=None)
    if data.get("code") != 0:
        raise RuntimeError(data.get("message") or f"获取二维码失败 (code={data.get('code')})")
    payload = data.get("data") or {}
    url = str(payload.get("url") or "")
    auth_code = str(payload.get("auth_code") or "")
    if not url or not auth_code:
        raise RuntimeError("B站返回缺少二维码链接或 auth_code")
    return {
        "auth_code": auth_code,
        "url": url,
        "qr_data_url": _make_svg_data_url(url),
    }


async def poll_qr_login(session: aiohttp.ClientSession, auth_code: str) -> dict[str, Any]:
    form = _sign_tv_params({"auth_code": auth_code, "local_id": "0"})
    async with session.post(
        POLL_URL,
        data=form,
        headers={"User-Agent": TV_UA},
        timeout=aiohttp.ClientTimeout(total=15),
    ) as resp:
        data: dict[str, Any] = await resp.json(content_type=None)
    code = int(data.get("code", -1))
    if code == 86039:
        return {"status": "waiting", "message": "等待手机 B 站 App 扫码..."}
    if code == 86090:
        return {"status": "scanned", "message": "已扫码，请在手机端点击确认登录"}
    if code == 86038:
        return {"status": "expired", "message": "二维码已过期，请重新生成"}
    if code == 0:
        info = data.get("data") or {}
        access_key = str(info.get("access_token") or "")
        if not access_key:
            return {"status": "error", "message": "登录成功但未返回 access_key"}
        return {
            "status": "ok",
            "access_key": access_key,
            "mid": int(info.get("mid") or 0),
        }
    return {
        "status": "error",
        "message": data.get("message") or f"扫码状态异常 (code={code})",
    }
