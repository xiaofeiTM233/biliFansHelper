# scripts/verify_web.py
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient

from src.log import setup_logging

setup_logging()

from main import app


def main() -> None:
    with TestClient(app) as client:
        # 无账号时的空响应
        assert client.get("/api/medals").json() == []
        assert client.get("/api/status").json() == []

        # 配置读写与校验
        settings = client.get("/api/settings").json()
        assert "like_cd" in settings and "danmaku_times" in settings
        updated = client.put("/api/settings", json={"like_cd": 5}).json()
        assert updated["like_cd"] == 5
        assert client.put("/api/settings", json={"like_cd": -5}).status_code == 422
        client.put("/api/settings", json={"like_cd": 2})
        assert client.put("/api/settings", json={"nope": 1}).status_code == 400

        # 手动触发一轮与按任务类型/房间单独执行
        assert client.post("/api/tasks/run").json() == {"started": True}
        assert client.post("/api/tasks/run", json={"task": "danmaku"}).json() == {"started": True}
        assert client.post("/api/tasks/run", json={"task": "like", "room_id": 1}).json() == {"started": True}
        assert client.post("/api/tasks/run", json={"task": "bad"}).status_code == 422

        # 日志拉取
        logs = client.get("/api/logs").json()
        assert isinstance(logs, list)

        # 账号增删：假账号建表失败仅记警告，不影响接口
        fake_key = "abcd1234efgh5678"
        added = client.post("/api/accounts", json={"name": "测试号", "access_key": fake_key})
        assert added.status_code == 200
        assert added.json()["access_key"] == "abcd****5678", added.json()
        assert client.post("/api/accounts", json={"name": "测试号", "access_key": "x"}).status_code == 400
        assert client.delete("/api/accounts/测试号").json() == {"removed": "测试号"}
        assert client.delete("/api/accounts/测试号").status_code == 404

    print("verify web: OK")


if __name__ == "__main__":
    main()
