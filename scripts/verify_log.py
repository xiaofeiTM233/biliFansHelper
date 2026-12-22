# scripts/verify_log.py
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from loguru import logger

from src.log import get_recent_logs, setup_logging

setup_logging()
logger.info("日志验收：控制台 + 文件 + 缓冲三路输出")

logs = get_recent_logs(10)
assert any("日志验收" in item["message"] for item in logs), "环形缓冲未收到日志"

files = list(Path("logs").glob("*.log"))
assert files, "日志文件未落盘"

print("verify log: OK")
