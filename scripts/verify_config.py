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

# 越界值校验（like_cd 不接受负值，单轮弹幕条数至少为 1）
try:
    Settings(**{**settings.model_dump(), "like_cd": -5})
    raise AssertionError("like_cd 非法负值未被拦截")
except ValueError:
    pass
try:
    Settings(**{**settings.model_dump(), "danmaku_count": 0})
    raise AssertionError("danmaku_count 为 0 未被拦截")
except ValueError:
    pass

# 粉丝团表情区间只接受空或两个不小于 1 的递增序号，文字池与区间至少配置一项
assert settings.danmaku_emote_range == [], "表情区间默认应为空"
for bad_range in ([0, 3], [2], [5, 1], [1, 2, 3]):
    try:
        Settings(**{**settings.model_dump(), "danmaku_emote_range": bad_range})
        raise AssertionError(f"非法表情区间未被拦截: {bad_range}")
    except ValueError:
        pass
assert Settings(
    **{**settings.model_dump(), "danmaku_emote_range": [2, 5]}
).danmaku_emote_range == [2, 5]
assert Settings(
    **{**settings.model_dump(), "danmaku_pool": [" [花] ", "[花]", ""]}
).danmaku_pool == ["[花]"]
try:
    Settings(**{**settings.model_dump(), "danmaku_pool": []})
    raise AssertionError("文字池与表情区间都为空未被拦截")
except ValueError:
    pass
assert (
    Settings(
        **{**settings.model_dump(), "danmaku_pool": [], "danmaku_emote_range": [1, 1]}
    ).danmaku_pool
    == []
)
try:
    settings.danmaku_pool = []
    raise AssertionError("赋值清空文字池未被拦截")
except ValueError:
    pass

print("verify config: OK")
