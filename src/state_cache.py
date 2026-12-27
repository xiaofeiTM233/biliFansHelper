# src/state_cache.py
import json
from datetime import date

from .log import logger
from .paths import BASE_DIR

STATE_PATH = BASE_DIR / "state.json"


def load_state() -> dict:
    # 读取状态缓存，只接受当天的数据，跨天后状态表需要重建
    try:
        data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    if not isinstance(data, dict) or data.get("day") != date.today().isoformat():
        return {}
    accounts = data.get("accounts")
    return accounts if isinstance(accounts, dict) else {}


def save_state(accounts: dict) -> bool:
    # 先写临时文件再替换，避免写入中断留下残缺缓存；失败只记录并返回 False，由调用方下一轮再写
    data = {"day": date.today().isoformat(), "accounts": accounts}
    tmp = STATE_PATH.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(STATE_PATH)
    except OSError as e:
        logger.warning(f"[缓存] 状态缓存写入失败: {e}")
        return False
    return True
