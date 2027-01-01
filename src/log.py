# src/log.py
import logging
import sys
from collections import deque

from loguru import logger

from .events import bus
from .paths import BASE_DIR

LOG_DIR = BASE_DIR / "logs"
BUFFER_SIZE = 500
# HTTP 服务相关日志统一带此前缀，与账号、房间的方括号标识保持同一样式
SERVICE_TAG = "[服务]"

# 环形缓冲保存最近日志，/api/logs 从这里拉取，避免每次读文件；WS 在线时同一份内容按条推给面板
_buffer: deque[dict] = deque(maxlen=BUFFER_SIZE)


class _InterceptHandler(logging.Handler):
    # 把标准库记录转交 loguru，异常栈原样透传，使第三方库日志与本项目共用同一套格式与落盘
    def __init__(self, tag: str) -> None:
        super().__init__()
        self._tag = tag

    def emit(self, record: logging.LogRecord) -> None:
        try:
            level: str | int = logger.level(record.levelname).name
        except ValueError:
            level = record.levelno
        logger.opt(exception=record.exc_info).log(
            level, f"{self._tag} {record.getMessage()}"
        )


def intercept_stdlib_logger(name: str, level: int, tag: str) -> None:
    # 接管整条命名空间：子 logger 未单独设级别时沿用父级，记录经处理器转交 loguru 后不再向根 logger 传播
    std_logger = logging.getLogger(name)
    std_logger.handlers.clear()
    std_logger.setLevel(level)
    std_logger.propagate = False
    std_logger.addHandler(_InterceptHandler(tag))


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
    # uvicorn 自带的控制台处理器与 loguru 格式不一，INFO 级的启动与 WebSocket 接入信息也不需要，只把 WARNING 及以上转交 loguru
    intercept_stdlib_logger("uvicorn", logging.WARNING, SERVICE_TAG)


def get_recent_logs(n: int = 200) -> list[dict]:
    # deque 不支持切片，先转 list 再取尾部
    logs = list(_buffer)
    return logs[-n:]
