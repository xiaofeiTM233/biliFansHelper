# scripts/verify_settings.py
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from pydantic import ValidationError

from src.config import Settings


def apply_patch(current: Settings, patch: dict) -> Settings:
    # 与 main.py 的 update_settings 同样的合并与逐项赋值顺序，用来复现保存时的校验
    merged = Settings(**{**current.model_dump(), **patch})
    for key in sorted(patch, key=lambda k: not patch[k]):
        setattr(current, key, getattr(merged, key))
    return current


def main() -> None:
    base = Settings().model_dump()
    cases = {
        "默认值": {},
        "清空文字只留表情": {"danmaku_pool": [], "danmaku_emote_range": [1, 10]},
        "清空表情只留文字": {"danmaku_pool": ["[花]"], "danmaku_emote_range": []},
        "观看顺序": {
            "watch_order_start": "03:00",
            "watch_order_rooms": [21452505, 22637261],
        },
        "观看顺序未设置": {"watch_order_start": "", "watch_order_rooms": []},
        "点赞轮数": {"like_rounds": 3},
        "旧配置 scheduled 观看": {"watch_mode": "scheduled"},
    }
    failed = False
    for name, patch in cases.items():
        try:
            apply_patch(Settings(**base), patch)
            print(f"OK   {name}")
        except ValidationError as e:
            failed = True
            print(f"FAIL {name}: {e}")
    # 两项都清空应被模型级校验拦下
    try:
        apply_patch(Settings(**base), {"danmaku_pool": [], "danmaku_emote_range": []})
        print("FAIL 两项都清空未被拦下")
        failed = True
    except ValidationError:
        print("OK   两项都清空被拦下")
    # 旧配置的 scheduled 观看应归一为自动，且不再保留观看时刻字段
    legacy = apply_patch(Settings(**base), {"watch_mode": "scheduled"})
    if legacy.watch_mode == "auto" and not hasattr(legacy, "watch_times"):
        print("OK   旧配置 scheduled 观看归一为自动")
    else:
        print(f"FAIL 旧配置 scheduled 观看归一为自动: {legacy.watch_mode}")
        failed = True
    print("verify settings:", "FAILED" if failed else "OK")
    sys.exit(1 if failed else 0)


main()
