# src/state_cache.py
import json
from datetime import date

from .log import logger
from .paths import BASE_DIR

STATE_PATH = BASE_DIR / "state.json"


def load_state() -> tuple[dict, dict]:
    # 读取状态缓存：账号的 uid、昵称与 medals 段的牌子状态跨天有效，rooms 里的任务状态只在当天有效
    try:
        data = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}, {}
    if not isinstance(data, dict):
        return {}, {}
    medals = data.get("medals")
    medals = medals if isinstance(medals, dict) else {}
    accounts = data.get("accounts")
    if not isinstance(accounts, dict):
        return {}, medals
    if data.get("day") == date.today().isoformat():
        return accounts, medals
    # 跨天只保留每个账号的 uid 与昵称，任务进度随 rooms 一起丢弃，状态表需要重建
    stale = {}
    for key, entry in accounts.items():
        if isinstance(entry, dict):
            stale[key] = {k: v for k, v in entry.items() if k in ("uid", "name")}
    return stale, medals


def save_state(accounts: dict, medals: dict) -> bool:
    # 先写临时文件再替换，避免写入中断留下残缺缓存；失败只记录并返回 False，由调用方下一轮再写
    data = {"day": date.today().isoformat(), "accounts": accounts, "medals": medals}
    tmp = STATE_PATH.with_suffix(".tmp")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(STATE_PATH)
    except OSError as e:
        logger.warning(f"[缓存] 状态缓存写入失败: {e}")
        return False
    return True
