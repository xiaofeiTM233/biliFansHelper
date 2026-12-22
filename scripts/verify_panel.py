# scripts/verify_panel.py
# 面板验收：线程内起 uvicorn，请求静态导出页与 API，结束后关闭服务
import sys
import threading
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import httpx
import uvicorn

from src.log import setup_logging

setup_logging()


def main() -> None:
    config = uvicorn.Config("main:app", port=5700, log_level="warning")
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    for _ in range(50):
        if server.started:
            break
        time.sleep(0.2)
    assert server.started, "服务未启动"

    try:
        client = httpx.Client(base_url="http://127.0.0.1:5700")
        home = client.get("/")
        assert home.status_code == 200, f"首页 {home.status_code}"
        assert "任务面板" in home.text, "首页未渲染中文标题"
        for path in ("/settings", "/logs", "/tasks"):
            resp = client.get(path, follow_redirects=True)
            assert resp.status_code == 200, f"{path} 返回 {resp.status_code}"
        assert "任务面板" in client.get("/tasks").text, "任务面板页未渲染"
        settings = client.get("/api/settings")
        assert settings.status_code == 200 and "like_cd" in settings.json()
        logs = client.get("/api/logs")
        assert logs.status_code == 200 and isinstance(logs.json(), list)
        assert client.get("/api/medals").status_code == 200
    finally:
        server.should_exit = True
        thread.join(timeout=5)

    print("verify panel: OK")


if __name__ == "__main__":
    main()
