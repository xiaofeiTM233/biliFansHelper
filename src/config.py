# src/config.py
import json
import os
import tempfile
import time

from pydantic import BaseModel, ConfigDict, Field

from .paths import BASE_DIR

SETTINGS_PATH = BASE_DIR / "settings.json"


class Settings(BaseModel):
    # 赋值即校验，供 PUT /api/settings 部分更新使用
    model_config = ConfigDict(validate_assignment=True)
    # 点赞间隔秒，-1 表示关闭；点赞总量固定 300 次（30x10）不进配置
    like_cd: int = Field(default=2, ge=-1)
    # 弹幕间隔秒、单轮条数、每房间每日总条数
    danmaku_cd: int = Field(default=10, ge=0)
    danmaku_count: int = Field(default=5, ge=0)
    danmaku_total: int = Field(default=10, ge=0)
    watchinglive: bool = True
    watchinglive_cd: int = Field(default=60, ge=0)
    # 亲密度阈值：今日亲密度达到该值的牌子跳过，0 表示全部执行
    min_intimacy_threshold: int = Field(default=0, ge=0)
    # 主播 uid 白/黑名单，白名单非空时只做白名单
    whitelist: list[int] = Field(default_factory=list)
    blacklist: list[int] = Field(default_factory=list)
    # 弹幕触发时刻（HH:MM），命中即执行一轮弹幕任务
    danmaku_times: list[str] = Field(
        default_factory=lambda: ["04:00", "10:00", "18:00"]
    )
    # 状态刷新轮询间隔秒
    interval: int = Field(default=120, ge=10)


# 支持按账号覆盖的配置项（interval 与 danmaku_times 仍由全局调度控制）
ACCOUNT_OVERRIDE_FIELDS = (
    "like_cd",
    "danmaku_cd",
    "danmaku_count",
    "danmaku_total",
    "watchinglive",
    "watchinglive_cd",
    "min_intimacy_threshold",
    "whitelist",
    "blacklist",
)


def load_settings() -> Settings:
    # 首次运行生成默认配置文件
    if not SETTINGS_PATH.exists():
        SETTINGS_PATH.write_text(
            json.dumps(Settings().model_dump(), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
    data = json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
    return Settings(**data)


def save_settings(settings: Settings) -> None:
    # 原子写：临时文件写完再替换；Windows 上实时扫描可能瞬时锁句柄，短暂重试
    payload = json.dumps(settings.model_dump(), ensure_ascii=False, indent=2)
    fd, tmp = tempfile.mkstemp(dir=str(SETTINGS_PATH.parent), suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(payload)
        for attempt in range(3):
            try:
                os.replace(tmp, SETTINGS_PATH)
                return
            except PermissionError:
                if attempt == 2:
                    raise
                time.sleep(0.2)
    except Exception:
        if os.path.exists(tmp):
            os.remove(tmp)
        raise
