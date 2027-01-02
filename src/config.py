# src/config.py
import json
import os
import tempfile
import time
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from .paths import BASE_DIR

SETTINGS_PATH = BASE_DIR / "settings.json"

# manual 仅响应面板手动执行；三类任务的非手动模式按各自实际差异命名，不共用一套取值
# 弹幕：round_robin 每轮轮询触发并在多房间之间轮回发送，sequential 到点触发并按房间顺序连发
DanmakuMode = Literal["manual", "round_robin", "sequential"]
# 点赞：auto 每轮轮询检测到开播后执行，scheduled 按时刻列表触发
LikeMode = Literal["manual", "auto", "scheduled"]
# 观看：scheduled 到达 watch_order_start 时按顺序观看一轮，没有每轮轮询
WatchMode = Literal["manual", "scheduled"]
_TASK_MODES = ("danmaku", "like", "watch")
# 调度器分发用的触发机制：每轮轮询触发与按时刻触发的取值，手动模式两者都不是
_EVERY_ROUND_MODE = {"danmaku": "round_robin", "like": "auto"}
_TIMED_MODE = {"danmaku": "sequential", "like": "scheduled"}
# 旧版三类任务共用 manual / auto / scheduled，读取时迁移为按任务命名的新值，避免已有配置校验失败
_LEGACY_MODES = {
    "danmaku_mode": {"auto": "round_robin", "scheduled": "sequential"},
    "watch_mode": {"auto": "scheduled"},
}


class Settings(BaseModel):
    # 赋值即校验，供 PUT /api/settings 部分更新使用
    model_config = ConfigDict(validate_assignment=True)
    # 三类任务各自的触发模式，默认手动；模式与时刻由全局调度控制，不进账号级覆盖
    danmaku_mode: DanmakuMode = "manual"
    like_mode: LikeMode = "manual"
    watch_mode: WatchMode = "manual"
    # 按时刻触发的模式（弹幕 sequential、点赞 scheduled）使用的时刻列表（HH:MM）
    danmaku_times: list[str] = Field(
        default_factory=lambda: ["04:00", "10:00", "18:00"]
    )
    like_times: list[str] = Field(default_factory=list)
    # 点赞间隔秒，每轮 300 次点赞的总量固定不进配置；是否执行只由触发方式决定
    like_cd: int = Field(default=2, ge=0)
    # 每个房间每天点赞上报的轮数，每轮上报一次 click_time=300
    like_rounds: int = Field(default=1, ge=1, le=20)
    # 弹幕间隔秒与单轮条数；每房间每日上限固定 10 条，不进配置，是否发送只由触发方式决定
    danmaku_cd: int = Field(default=10, ge=0)
    danmaku_count: int = Field(default=5, ge=1)
    # 弹幕文字池，发送时与粉丝团表情一起随机取，只走全局不进账号级覆盖
    danmaku_pool: list[str] = Field(default_factory=lambda: ["[花]", "[比心]"])
    # 粉丝团表情序号区间 [起, 止]，从 1 起含两端，按直播间表情包顺序取，为空表示不使用
    danmaku_emote_range: list[int] = Field(default_factory=list)
    # 亲密度阈值：今日亲密度达到该值的牌子跳过，0 表示全部执行
    min_intimacy_threshold: int = Field(default=0, ge=0)
    # 牌子储值已满时仍执行的任务类型，默认只发弹幕
    storage_full_danmaku: bool = True
    storage_full_like: bool = False
    storage_full_watch: bool = False
    # 主播 uid 白/黑名单，白名单非空时只做白名单
    whitelist: list[int] = Field(default_factory=list)
    blacklist: list[int] = Field(default_factory=list)
    # 状态刷新轮询间隔秒
    interval: int = Field(default=120, ge=10)
    # 观看顺序：每天从该时刻起按房间列表依次观看，每个房间固定时长；列表为空或无时刻则不启用
    watch_order_start: str = ""
    watch_order_rooms: list[int] = Field(default_factory=list)
    # 自动补位：已选房间排完后，空余位置按亲密度从高到低补满；关闭时只看已选房间
    watch_order_autofill: bool = True
    # 访问令牌：非空时全部 /api 接口要求 Authorization: Bearer 令牌，空表示不启用鉴权
    access_token: str = ""
    # 允许跨域访问接口的前端来源（协议+域名+端口）；默认预置公共面板域名，面板与服务端分离部署时直接可用
    allow_origins: list[str] = Field(
        default_factory=lambda: ["https://bilifans.02000721.xyz"]
    )

    @field_validator("access_token")
    @classmethod
    def _trim_token(cls, token: str) -> str:
        # 首尾空白多为粘贴带入，保留会导致客户端永远比对不上
        return token.strip()

    @field_validator("allow_origins")
    @classmethod
    def _check_origins(cls, origins: list[str]) -> list[str]:
        # 去重并去掉尾部斜杠，使浏览器发来的 Origin 头能精确匹配；来源必须带协议否则永远匹配不上
        cleaned: list[str] = []
        for origin in origins:
            origin = origin.strip().rstrip("/")
            if origin and origin not in cleaned:
                cleaned.append(origin)
        for origin in cleaned:
            if not origin.startswith(("http://", "https://")):
                raise ValueError(f"允许来源需带协议: {origin}")
        return cleaned

    @field_validator("danmaku_times", "like_times", "watch_order_start")
    @classmethod
    def _check_times(cls, times: list[str] | str) -> list[str] | str:
        # 时刻只接受 HH:MM，避免调度时解析失败；观看顺序开始时刻允许为空表示不启用
        if isinstance(times, str):
            if times == "":
                return times
            cls._check_times([times])
            return times
        for t in times:
            hour, _, minute = t.partition(":")
            if not (
                hour.isdigit()
                and minute.isdigit()
                and 0 <= int(hour) < 24
                and 0 <= int(minute) < 60
            ):
                raise ValueError(f"时刻格式应为 HH:MM: {t}")
        return times

    @field_validator("danmaku_pool")
    @classmethod
    def _check_pool(cls, pool: list[str]) -> list[str]:
        # 去空白与重复并保持原顺序；允许清空，由模型级校验保证与表情区间至少配置一项
        return list(dict.fromkeys(m.strip() for m in pool if m.strip()))

    @field_validator("danmaku_emote_range")
    @classmethod
    def _check_emote_range(cls, emote_range: list[int]) -> list[int]:
        # 只接受空或 [起, 止]，序号从 1 起且止不小于起，避免区间切片出现负长度
        if not emote_range:
            return []
        if len(emote_range) != 2 or any(i < 1 for i in emote_range):
            raise ValueError("粉丝团表情区间应为两个不小于 1 的序号")
        if emote_range[0] > emote_range[1]:
            raise ValueError("粉丝团表情区间止序号不应小于起序号")
        return emote_range

    @model_validator(mode="after")
    def _check_danmaku_sources(self) -> "Settings":
        # 文字池与表情区间都为空时弹幕无从取词
        if not self.danmaku_pool and not self.danmaku_emote_range:
            raise ValueError("弹幕内容与粉丝团表情区间至少配置一项")
        return self

    def task_mode(self, task: str) -> str:
        return getattr(self, f"{task}_mode")

    def fires_every_round(self, task: str) -> bool:
        return self.task_mode(task) == _EVERY_ROUND_MODE.get(task)

    def fires_at_times(self, task: str) -> bool:
        return self.task_mode(task) == _TIMED_MODE.get(task)

    def task_times(self, task: str) -> list[str]:
        return getattr(self, f"{task}_times")


# 支持按账号覆盖的配置项（模式、时刻与 interval 仍由全局调度控制）
ACCOUNT_OVERRIDE_FIELDS = (
    "like_cd",
    "like_rounds",
    "danmaku_cd",
    "danmaku_count",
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
    for key, mapping in _LEGACY_MODES.items():
        if data.get(key) in mapping:
            data[key] = mapping[data[key]]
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
