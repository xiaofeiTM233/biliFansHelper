# scripts/verify_web.py
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi import HTTPException
from fastapi.testclient import TestClient

from src.log import setup_logging

setup_logging()

import main
from src.scheduler import AccountWorker

# 账号数据落到临时文件，避免触碰真实 store.json
main.STORE_PATH = Path(tempfile.mkdtemp()) / "store.json"

FAKE_UID = 10086


async def fake_verify(access_key: str) -> dict:
    if access_key == "bad":
        raise HTTPException(status_code=400, detail="access_key 不可用")
    return {"uid": FAKE_UID, "name": "测试号", "access_key": access_key}


async def fake_bootstrap(self) -> None:
    # 建表需要真实网络，验收脚本只验证接口契约
    self.uid = self.uid or FAKE_UID


main.verify_access_key = fake_verify
AccountWorker.bootstrap = fake_bootstrap


def main_fn() -> None:
    with TestClient(main.app) as client:
        # 无账号时的空响应
        assert client.get("/api/medals").json() == []
        assert client.get("/api/status").json() == []
        assert client.get("/api/accounts").json() == []

        # 配置读写与校验
        settings = client.get("/api/settings").json()
        assert "like_cd" in settings and "danmaku_times" in settings
        updated = client.put("/api/settings", json={"like_cd": 5}).json()
        assert updated["like_cd"] == 5
        assert client.put("/api/settings", json={"like_cd": -5}).status_code == 422
        client.put("/api/settings", json={"like_cd": 2})
        assert client.put("/api/settings", json={"nope": 1}).status_code == 400

        # 粉丝团表情区间：非法序号 422；文字池与区间互相依赖，同一次提交先清文字池后设区间应成功
        assert (
            client.put(
                "/api/settings", json={"danmaku_emote_range": [5, 1]}
            ).status_code
            == 422
        )
        cleared = client.put(
            "/api/settings", json={"danmaku_pool": [], "danmaku_emote_range": [1, 2]}
        ).json()
        assert cleared["danmaku_pool"] == [] and cleared["danmaku_emote_range"] == [
            1,
            2,
        ]
        assert (
            client.put("/api/settings", json={"danmaku_emote_range": []}).status_code
            == 422
        )
        client.put(
            "/api/settings",
            json={"danmaku_pool": ["[花]", "[比心]"], "danmaku_emote_range": []},
        )

        # 三任务模式与定时时刻：默认手动，模式枚举与时刻格式受校验；观看没有定时时刻
        for task in ("danmaku", "like", "watch"):
            assert settings[f"{task}_mode"] == "manual", f"{task} 默认应为手动"
            if task != "watch":
                assert f"{task}_times" in settings
        assert "watch_times" not in settings, "观看不应有定时时刻字段"
        updated = client.put(
            "/api/settings",
            json={
                "like_mode": "auto",
                "like_times": ["09:30"],
                "watch_mode": "scheduled",
            },
        ).json()
        # 旧配置的 scheduled 观看按自动处理
        assert updated["like_mode"] == "auto" and updated["like_times"] == ["09:30"]
        assert updated["watch_mode"] == "auto", "scheduled 观看应归一为自动"
        assert (
            client.put("/api/settings", json={"like_mode": "sometimes"}).status_code
            == 422
        )
        assert (
            client.put("/api/settings", json={"like_times": ["25:00"]}).status_code
            == 422
        )
        client.put(
            "/api/settings",
            json={"like_mode": "manual", "like_times": [], "watch_mode": "manual"},
        )

        # 手动触发一轮与按任务类型/账号/房间单独执行
        assert client.post("/api/tasks/run").json() == {"started": True}
        assert client.post("/api/tasks/run", json={"task": "danmaku"}).json() == {
            "started": True
        }
        assert client.post(
            "/api/tasks/run", json={"task": "like", "room_ids": [1]}
        ).json() == {"started": True}
        assert client.post("/api/tasks/run", json={"task": "bad"}).status_code == 422

        # 日志拉取
        logs = client.get("/api/logs").json()
        assert isinstance(logs, list)

        # access_key 测试接口
        assert (
            client.post("/api/accounts/test", json={"access_key": ""}).status_code
            == 400
        )
        assert (
            client.post("/api/accounts/test", json={"access_key": "bad"}).status_code
            == 400
        )
        tested = client.post(
            "/api/accounts/test", json={"access_key": "ak-test-1234"}
        ).json()
        assert tested == {"ok": True, "uid": FAKE_UID, "name": "测试号"}, tested

        # 添加账号：昵称与 uid 由校验接口回填，access_key 脱敏返回
        assert client.post("/api/accounts", json={"access_key": ""}).status_code == 400
        added = client.post("/api/accounts", json={"access_key": "ak-test-1234"})
        assert added.status_code == 200, added.text
        body = added.json()
        assert body["uid"] == FAKE_UID and body["name"] == "测试号", body
        assert body["access_key"] == "ak-t****1234", body
        assert body["enabled"] is True and body["overrides"] == {}, body
        assert (
            client.post(
                "/api/accounts", json={"access_key": "ak-test-1234"}
            ).status_code
            == 400
        )
        assert (
            client.post(
                "/api/accounts", json={"access_key": "ak-other-5678"}
            ).status_code
            == 400
        )
        assert [item["uid"] for item in client.get("/api/accounts").json()] == [
            FAKE_UID
        ]

        # 已保存账号的测试接口
        assert client.post("/api/accounts/999/test").status_code == 404
        assert client.post(f"/api/accounts/{FAKE_UID}/test").json()["ok"] is True

        # 停用与启用
        patched = client.patch(
            f"/api/accounts/{FAKE_UID}", json={"enabled": False}
        ).json()
        assert patched["enabled"] is False, patched
        assert client.post(
            "/api/tasks/run", json={"task": "all", "account": "测试号"}
        ).json() == {"started": True}
        assert (
            client.patch(f"/api/accounts/{FAKE_UID}", json={"enabled": True}).json()[
                "enabled"
            ]
            is True
        )

        # 账号级配置覆盖：只允许白名单字段，并同步到该账号的有效配置
        worker = main.scheduler.workers[0]
        assert (
            client.patch("/api/accounts/999", json={"overrides": {}}).status_code == 404
        )
        assert (
            client.patch(
                f"/api/accounts/{FAKE_UID}", json={"overrides": {"nope": 1}}
            ).status_code
            == 400
        )
        assert (
            client.patch(
                f"/api/accounts/{FAKE_UID}", json={"overrides": {"like_cd": -5}}
            ).status_code
            == 422
        )
        assert (
            client.patch(
                f"/api/accounts/{FAKE_UID}", json={"overrides": [1]}
            ).status_code
            == 400
        )
        overridden = client.patch(
            f"/api/accounts/{FAKE_UID}",
            json={"overrides": {"like_cd": 7, "danmaku_count": 3}},
        ).json()
        assert overridden["overrides"] == {"like_cd": 7, "danmaku_count": 3}, overridden
        assert worker.settings.like_cd == 7 and worker.settings.danmaku_count == 3
        assert worker.settings.danmaku_cd == main.scheduler.settings.danmaku_cd
        cleared = client.patch(
            f"/api/accounts/{FAKE_UID}", json={"overrides": {}}
        ).json()
        assert cleared["overrides"] == {} and worker.settings.like_cd == 2, cleared

        # 删除账号
        assert client.delete(f"/api/accounts/{FAKE_UID}").json() == {
            "removed": FAKE_UID
        }
        assert client.delete(f"/api/accounts/{FAKE_UID}").status_code == 404
        assert client.get("/api/accounts").json() == []
        assert main.scheduler.workers == []

    print("verify web: OK")


if __name__ == "__main__":
    main_fn()
