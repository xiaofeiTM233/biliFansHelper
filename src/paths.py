# src/paths.py
import sys
from pathlib import Path

# 打包（PyInstaller）运行时：只读资源位于 _MEIPASS 解压目录，可写数据锚定 exe 所在目录
FROZEN = bool(getattr(sys, "frozen", False))
RESOURCE_DIR = (
    Path(getattr(sys, "_MEIPASS", ""))
    if FROZEN
    else Path(__file__).resolve().parent.parent
)
# settings.json / store.json / logs 等运行时可写文件一律落 exe 旁边
BASE_DIR = Path(sys.executable).resolve().parent if FROZEN else RESOURCE_DIR
