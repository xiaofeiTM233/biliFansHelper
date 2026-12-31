# src/log.py
import sys
from collections import deque

from loguru import logger

from .events import bus
from .paths import BASE_DIR

LOG_DIR = BASE_DIR / "logs"
BUFFER_SIZE = 500

# 环形缓冲保存最近日志，/api/logs 从这里拉取，避免每次读文件；WS 在线时同一份内容按条推给面板
_buffer: deque[dict] = deque(maxlen=BUFFER_SIZE)


def _buffer_sink(message) -> None:
    record = message.record
    entry = {
        "time": record["time"].strftime("%Y-%m-%d %H:%M:%S"),
        "level": record["level"].name,
        "message": record["message"],
    }
    _buffer.append(entry)
    bus.publish("log", **entry)


def setup_logging() -> None:
    # 管道/重定向场景下 Windows 默认 GBK，统一 UTF-8 避免乱码
    sys.stdout.reconfigure(encoding="utf-8")

    # 启动即建目录；文件按天轮转保留 30 天，enqueue 保证多线程写入安全
    LOG_DIR.mkdir(exist_ok=True)
    logger.remove()
    logger.add(
        sys.stdout,
        level="INFO",
        format="<green>{time:YYYY-MM-DD HH:mm:ss}</green> [<level>{level}</level>]{message}",
    )
    logger.add(
        LOG_DIR / "BiliFansHelper_{time:YYYY-MM-DD}.log",
        level="INFO",
        rotation="00:00",
        retention="30 days",
        encoding="utf-8",
        format="{time:YYYY-MM-DD HH:mm:ss} [{level}]{message}",
        enqueue=True,
    )
    logger.add(_buffer_sink, level="INFO")


def get_recent_logs(n: int = 200) -> list[dict]:
    # deque 不支持切片，先转 list 再取尾部
    logs = list(_buffer)
    return logs[-n:]
