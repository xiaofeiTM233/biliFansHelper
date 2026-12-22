# scripts/verify_config.py
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from src.config import SETTINGS_PATH, Settings, load_settings, save_settings

# 缺文件时生成默认配置
if SETTINGS_PATH.exists():
    SETTINGS_PATH.unlink()
settings = load_settings()
assert SETTINGS_PATH.exists(), "默认配置未生成"
assert settings.like_cd == 2 and settings.danmaku_times == ["04:00", "10:00", "18:00"]

# 修改后原子写回并可重新读取
settings.like_cd = 5
save_settings(settings)
reloaded = load_settings()
assert reloaded.like_cd == 5, "配置未落盘"
settings.like_cd = 2
save_settings(settings)

# 越界值校验（like_cd=-1 为合法的关闭值）
try:
    Settings(**{**settings.model_dump(), "like_cd": -5})
    raise AssertionError("like_cd 非法负值未被拦截")
except ValueError:
    pass

print("verify config: OK")
