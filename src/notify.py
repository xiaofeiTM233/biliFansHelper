# src/notify.py
import asyncio
import json
import re
from datetime import datetime
from typing import Any, Literal
from urllib.parse import quote

import aiohttp
from pydantic import BaseModel, Field

from .log import logger

NotifyChannelType = Literal[
    "qmsgv3",
    "serverchan",
    "pushplus",
    "bark",
    "telegram",
    "wecom",
    "dingtalk",
    "webhook",
]


class NotifyChannel(BaseModel):
    id: str = ""
    type: NotifyChannelType = "qmsgv3"
    name: str = ""
    enabled: bool = True
    config: dict[str, Any] = Field(default_factory=dict)


class NotifySettings(BaseModel):
    enabled: bool = False
    on_task_complete: bool = True
    on_error: bool = True
    daily_summary_enabled: bool = False
    daily_summary_time: str = "23:50"
    channels: list[NotifyChannel] = Field(default_factory=list)


def _utf16_truncate(text: str, max_len: int = 2000) -> str:
    if len(text.encode("utf-16-le")) // 2 <= max_len:
        return text
    limit = max_len - 3
    chars: list[str] = []
    used = 0
    for ch in text:
        ch_len = 2 if ord(ch) > 0xFFFF else 1
        if used + ch_len > limit:
            break
        chars.append(ch)
        used += ch_len
    return "".join(chars) + "..."


def _plain_from_markdown(md: str) -> str:
    lines: list[str] = []
    for raw in md.splitlines():
        line = raw.strip()
        if line in ("***", "---"):
            lines.append("--------------------")
            continue
        line = re.sub(r"^#+\s*", "", line)
        line = re.sub(r"^>\s*", "", line)
        line = re.sub(r"\*\*(.+?)\*\*", r"\1", line)
        lines.append(line)
    return "\n".join(lines).strip()


def format_task_report(
    trigger: str,
    account_rows: list[dict[str, Any]],
    *,
    errors: list[str] | None = None,
) -> tuple[str, str]:
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    title = f"BiliFansHelper 任务报告（{trigger}）"
    lines = [f"# {title}", ""]
    for row in account_rows:
        lines.append(f"- **[账号]** {row['name']}")
        lines.append(
            f"    - 粉丝牌: {row['rooms']} 个（直播中 {row['live']}）"
        )
        lines.append(
            f"    - 弹幕: 今日已发 {row['danmaku_sent']} 条（完成 {row['danmaku_done']} 房）"
        )
        lines.append(
            f"    - 点赞: 完成 {row['like_done']} 房 | 观看: 完成 {row['watch_done']} 房"
        )
    if errors:
        lines.append("")
        lines.append("- **[异常记录]**")
        for err in errors[:6]:
            lines.append(f"    - {err}")
    lines.extend(["", "***", f"> {now}"])
    return title, "\n".join(lines)


def format_error_report(account: str, detail: str) -> tuple[str, str]:
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    title = f"BiliFansHelper 异常告警 · {account}"
    lines = [
        f"# {title}",
        "",
        f"- **[账号]** {account}",
        f"- **[详情]** {detail}",
        "",
        "***",
        f"> {now}",
    ]
    return title, "\n".join(lines)


async def send_channel(
    session: aiohttp.ClientSession,
    channel: NotifyChannel,
    title: str,
    markdown_body: str,
) -> dict[str, Any]:
    cfg = channel.config or {}
    timeout = aiohttp.ClientTimeout(total=15)
    t = channel.type
    try:
        if t == "qmsgv3":
            key = str(cfg.get("key") or "").strip()
            if not key:
                return {"ok": False, "detail": "Qmsg v3 缺少 key"}
            group = str(cfg.get("group") or "").strip()
            use_md = bool(cfg.get("use_markdown", True))
            if use_md:
                msg = _utf16_truncate(markdown_body, 2000)
                payload: dict[str, Any] = {"msg": msg, "type": 1}
                if group:
                    payload["group"] = group
                async with session.post(
                    f"https://qmsg.zendee.cn/v3/jsend/{key}",
                    json=payload,
                    timeout=timeout,
                ) as resp:
                    res = await resp.json(content_type=None)
            else:
                msg = _plain_from_markdown(markdown_body)[:1800]
                form: dict[str, str] = {"msg": msg}
                if group:
                    form["group"] = group
                async with session.post(
                    f"https://qmsg.zendee.cn/v3/send/{key}",
                    data=form,
                    timeout=timeout,
                ) as resp:
                    res = await resp.json(content_type=None)
            ok = bool(isinstance(res, dict) and res.get("success"))
            return {"ok": ok, "detail": str(res.get("reason") if isinstance(res, dict) else res)}

        if t == "serverchan":
            sendkey = str(cfg.get("sendkey") or "").strip()
            if not sendkey:
                return {"ok": False, "detail": "Server酱 缺少 sendkey"}
            m = re.match(r"^sctp(\d+)t", sendkey, re.IGNORECASE)
            if m:
                url = f"https://{m.group(1)}.push.ft07.com/send/{sendkey}.send"
            else:
                url = f"https://sctapi.ftqq.com/{sendkey}.send"
            async with session.post(
                url,
                json={"title": title, "desp": markdown_body},
                timeout=timeout,
            ) as resp:
                res = await resp.json(content_type=None)
            ok = isinstance(res, dict) and int(res.get("code", -1)) == 0
            return {"ok": ok, "detail": str(res.get("message") if isinstance(res, dict) else res)}

        if t == "pushplus":
            token = str(cfg.get("token") or "").strip()
            if not token:
                return {"ok": False, "detail": "PushPlus 缺少 token"}
            tpl = str(cfg.get("template") or "markdown").strip() or "markdown"
            payload = {
                "token": token,
                "title": title,
                "content": markdown_body if tpl == "markdown" else _plain_from_markdown(markdown_body),
                "template": tpl,
            }
            topic = str(cfg.get("topic") or "").strip()
            if topic:
                payload["topic"] = topic
            async with session.post(
                "https://www.pushplus.plus/send",
                json=payload,
                timeout=timeout,
            ) as resp:
                res = await resp.json(content_type=None)
            ok = isinstance(res, dict) and int(res.get("code", -1)) == 200
            return {"ok": ok, "detail": str(res.get("msg") if isinstance(res, dict) else res)}

        if t == "bark":
            key = str(cfg.get("key") or "").strip()
            if not key:
                return {"ok": False, "detail": "Bark 缺少 key"}
            server = str(cfg.get("server") or "https://api.day.app").strip().rstrip("/")
            group = str(cfg.get("group") or "BiliFansHelper").strip()
            payload = {
                "title": title,
                "body": _plain_from_markdown(markdown_body),
                "group": group,
            }
            async with session.post(
                f"{server}/{quote(key, safe='')}",
                json=payload,
                timeout=timeout,
            ) as resp:
                res = await resp.json(content_type=None)
            ok = isinstance(res, dict) and int(res.get("code", -1)) == 200
            return {"ok": ok, "detail": str(res.get("message") if isinstance(res, dict) else res)}

        if t == "telegram":
            bot_token = str(cfg.get("bot_token") or "").strip()
            chat_id = str(cfg.get("chat_id") or "").strip()
            if not bot_token or not chat_id:
                return {"ok": False, "detail": "Telegram 缺少 bot_token 或 chat_id"}
            api_host = str(cfg.get("api_host") or "https://api.telegram.org").strip().rstrip("/")
            async with session.post(
                f"{api_host}/bot{bot_token}/sendMessage",
                json={"chat_id": chat_id, "text": _plain_from_markdown(markdown_body)},
                timeout=timeout,
            ) as resp:
                res = await resp.json(content_type=None)
            ok = isinstance(res, dict) and bool(res.get("ok"))
            return {"ok": ok, "detail": "ok" if ok else str(res)}

        if t == "wecom":
            url = str(cfg.get("webhook_url") or "").strip()
            if not url:
                return {"ok": False, "detail": "企业微信 缺少 webhook_url"}
            async with session.post(
                url,
                json={"msgtype": "markdown", "markdown": {"content": markdown_body}},
                timeout=timeout,
            ) as resp:
                res = await resp.json(content_type=None)
            ok = isinstance(res, dict) and int(res.get("errcode", -1)) == 0
            return {"ok": ok, "detail": str(res.get("errmsg") if isinstance(res, dict) else res)}

        if t == "dingtalk":
            url = str(cfg.get("webhook_url") or "").strip()
            if not url:
                return {"ok": False, "detail": "钉钉 缺少 webhook_url"}
            async with session.post(
                url,
                json={"msgtype": "markdown", "markdown": {"title": title, "text": markdown_body}},
                timeout=timeout,
            ) as resp:
                res = await resp.json(content_type=None)
            ok = isinstance(res, dict) and int(res.get("errcode", -1)) == 0
            return {"ok": ok, "detail": str(res.get("errmsg") if isinstance(res, dict) else res)}

        if t == "webhook":
            url = str(cfg.get("url") or "").strip()
            if not url:
                return {"ok": False, "detail": "自定义 Webhook 缺少 url"}
            tpl = str(cfg.get("body_template") or '{"title": #title#, "content": #content#}').strip()
            body_str = tpl.replace("#title#", json.dumps(title, ensure_ascii=False)).replace(
                "#content#", json.dumps(markdown_body, ensure_ascii=False)
            )
            async with session.post(
                url,
                data=body_str.encode("utf-8"),
                headers={"Content-Type": "application/json; charset=utf-8"},
                timeout=timeout,
            ) as resp:
                text = (await resp.text())[:200]
                return {"ok": 200 <= resp.status < 300, "detail": f"HTTP {resp.status}: {text}"}

        return {"ok": False, "detail": f"不支持的通道类型: {t}"}
    except Exception as e:
        return {"ok": False, "detail": str(e)}


async def dispatch_notify(
    session: aiohttp.ClientSession | None,
    notify_settings: NotifySettings,
    title: str,
    markdown_body: str,
    *,
    channel_id: str | None = None,
    force: bool = False,
) -> list[dict[str, Any]]:
    if not force and not notify_settings.enabled:
        return []
    targets = [
        ch
        for ch in notify_settings.channels
        if (channel_id and ch.id == channel_id) or (not channel_id and ch.enabled)
    ]
    if not targets:
        return []

    own_session = session is None or session.closed
    sess = aiohttp.ClientSession() if own_session else session
    results: list[dict[str, Any]] = []
    try:
        for ch in targets:
            res = await send_channel(sess, ch, title, markdown_body)
            item = {
                "id": ch.id,
                "type": ch.type,
                "name": ch.name or ch.type,
                **res,
            }
            results.append(item)
            if res["ok"]:
                logger.info(f"[推送] {item['name']}({ch.type}) 发送成功")
            else:
                logger.error(f"[推送] {item['name']}({ch.type}) 发送失败: {res['detail']}")
    finally:
        if own_session:
            await sess.close()
    return results
