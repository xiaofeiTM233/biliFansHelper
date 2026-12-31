# src/state_cache.py
import json
from datetime import date

from .log import logger
from .paths import BASE_DIR

STATE_PATH = BASE_DIR / "state.json"


def load_state() -> tuple[dict, dict]:
    # 读取状态缓存：today 段整体按日期归属，不是当天的整段丢弃，不再逐房间比对日期
    # medals 段记录牌子的点亮与储值状态，跨天保留
    try:
        data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}, {}
    if not isinstance(data, dict):
        return {}, {}
    medals = data.get("medals")
    medals = medals if isinstance(medals, dict) else {}
    today = data.get("today")
    if not isinstance(today, dict) or today.get("day") != date.today().isoformat():
        return {}, medals
    accounts = today.get("accounts")
    return (accounts if isinstance(accounts, dict) else {}), medals


def save_state(accounts: dict, medals: dict) -> bool:
    # 先写临时文件再替换，避免写入中断留下残缺缓存；失败只记录并返回 False，由调用方下一轮再写
    data = {
        "today": {"day": date.today().isoformat(), "accounts": accounts},
        "medals": medals,
    }
    tmp = STATE_PATH.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(STATE_PATH)
    except OSError as e:
        logger.warning(f"[缓存] 状态缓存写入失败: {e}")
        return False
    return True
