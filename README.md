# 粉丝团任务助手

B 站粉丝团任务自动化：弹幕打卡、点赞、观看挂机，前后端分离。

以「粉丝团任务完成状态」为决策依据：启动建表，定时循环「刷新 → 按配置路由 → 执行 → 复检」。

## 结构

```
├── main.py              # 入口壳：FastAPI 启动、路由、托管前端
├── src/
│   ├── api.py           # B 站接口封装：panel、任务面板、弹幕、点赞、心跳、APP 签名
│   ├── scheduler.py     # 调度器 + 状态表 + 任务执行循环
│   ├── config.py        # 设置读写
│   └── log.py           # 日志：loguru 按天轮转 + 内存环形缓冲
├── panel/               # 前端（Next.js 静态导出）
├── settings.json        # 配置（运行时生成，不入库）
├── store.json           # 账号（运行时生成，不入库）
└── logs/                # 日志（运行时生成）
```

## 文档

- [docs/开工计划.md](docs/开工计划.md) — 架构、接口规格（含心跳逆向规格）、风险决策
- [docs/分步实现计划.md](docs/分步实现计划.md) — 分步任务、验收标准、提交点

## 开发

```bash
uv sync
uv run uvicorn main:app --port 5700
```

前端：

```bash
cd panel && npm install && npm run build
```

## 构建 exe

需要 Node.js 与 uv：

```bash
build.bat
```

产物在 `dist/fans-medal.exe`，首次运行在其同目录生成 settings.json / store.json / logs/。
