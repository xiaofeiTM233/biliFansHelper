"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

type Settings = {
  like_cd: number;
  danmaku_cd: number;
  danmaku_count: number;
  danmaku_total: number;
  watchinglive: boolean;
  watchinglive_cd: number;
  min_intimacy_threshold: number;
  whitelist: number[];
  blacklist: number[];
  danmaku_times: string[];
  interval: number;
};

type Account = { name: string; access_key: string };

// 名单与时刻列表以逗号分隔文本编辑，提交时拆分为数组
function joinList(list: (string | number)[]): string {
  return list.join(",");
}

function splitIds(text: string): number[] {
  return text
    .split(/[,，\s]+/)
    .filter(Boolean)
    .map(Number)
    .filter((n) => Number.isFinite(n) && n > 0);
}

function splitTimes(text: string): string[] {
  return text
    .split(/[,，\s]+/)
    .filter(Boolean)
    .filter((t) => /^\d{1,2}:\d{2}$/.test(t));
}

export default function SettingsPage() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [whitelistText, setWhitelistText] = useState("");
  const [blacklistText, setBlacklistText] = useState("");
  const [timesText, setTimesText] = useState("");
  const [message, setMessage] = useState("");
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [newName, setNewName] = useState("");
  const [newKey, setNewKey] = useState("");

  const load = useCallback(async () => {
    const [data, accountList] = await Promise.all([
      api<Settings>("/api/settings"),
      api<Account[]>("/api/accounts"),
    ]);
    setSettings(data);
    setWhitelistText(joinList(data.whitelist));
    setBlacklistText(joinList(data.blacklist));
    setTimesText(joinList(data.danmaku_times));
    setAccounts(accountList);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  if (!settings) return <div className="card">加载中…</div>;

  const set = (key: keyof Settings, value: string | boolean) => {
    setSettings((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        [key]: typeof value === "string" && value !== "" ? Number(value) : value,
      } as Settings;
    });
  };

  const save = async () => {
    const payload: Settings = {
      ...settings,
      whitelist: splitIds(whitelistText),
      blacklist: splitIds(blacklistText),
      danmaku_times: splitTimes(timesText),
    };
    try {
      await api("/api/settings", { method: "PUT", body: JSON.stringify(payload) });
      setMessage("已保存");
    } catch (e) {
      setMessage(`保存失败: ${e}`);
    }
  };

  const addAccount = async () => {
    try {
      await api("/api/accounts", {
        method: "POST",
        body: JSON.stringify({ name: newName, access_key: newKey }),
      });
      setNewName("");
      setNewKey("");
      setMessage("账号已添加");
      load();
    } catch (e) {
      setMessage(`添加失败: ${e}`);
    }
  };

  const removeAccount = async (name: string) => {
    await api(`/api/accounts/${encodeURIComponent(name)}`, { method: "DELETE" });
    load();
  };

  return (
    <div>
      <h1>设置</h1>
      <div className="card">
        <h2>任务配置</h2>
        <div className="form-row">
          <div>
            <label>点赞间隔秒（-1 关闭，总量固定 300）</label>
            <input
              type="number"
              value={settings.like_cd}
              onChange={(e) => set("like_cd", e.target.value)}
            />
          </div>
          <div>
            <label>弹幕间隔秒</label>
            <input
              type="number"
              value={settings.danmaku_cd}
              onChange={(e) => set("danmaku_cd", e.target.value)}
            />
          </div>
          <div>
            <label>弹幕单轮条数（0 关闭）</label>
            <input
              type="number"
              value={settings.danmaku_count}
              onChange={(e) => set("danmaku_count", e.target.value)}
            />
          </div>
          <div>
            <label>弹幕每日上限</label>
            <input
              type="number"
              value={settings.danmaku_total}
              onChange={(e) => set("danmaku_total", e.target.value)}
            />
          </div>
        </div>
        <div className="form-row">
          <div>
            <label>观看挂机</label>
            <label>
              <input
                type="checkbox"
                checked={settings.watchinglive}
                onChange={(e) => set("watchinglive", e.target.checked)}
              />{" "}
              开启
            </label>
          </div>
          <div>
            <label>观看心跳间隔秒</label>
            <input
              type="number"
              value={settings.watchinglive_cd}
              onChange={(e) => set("watchinglive_cd", e.target.value)}
            />
          </div>
          <div>
            <label>今日亲密度阈值（达标跳过，0 全做）</label>
            <input
              type="number"
              value={settings.min_intimacy_threshold}
              onChange={(e) => set("min_intimacy_threshold", e.target.value)}
            />
          </div>
          <div>
            <label>状态刷新间隔秒</label>
            <input
              type="number"
              value={settings.interval}
              onChange={(e) => set("interval", e.target.value)}
            />
          </div>
        </div>
        <label>弹幕触发时刻（HH:MM，逗号分隔）</label>
        <input type="text" value={timesText} onChange={(e) => setTimesText(e.target.value)} />
        <label>白名单（主播 uid，逗号分隔，非空时只做名单内）</label>
        <input type="text" value={whitelistText} onChange={(e) => setWhitelistText(e.target.value)} />
        <label>黑名单（主播 uid，逗号分隔）</label>
        <input type="text" value={blacklistText} onChange={(e) => setBlacklistText(e.target.value)} />
        <div className="actions" style={{ marginTop: 12 }}>
          <button onClick={save}>保存</button>
          <span className="muted">{message}</span>
        </div>
      </div>

      <div className="card">
        <h2>账号</h2>
        <table>
          <thead>
            <tr>
              <th>名称</th>
              <th>access_key</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.name}>
                <td>{account.name}</td>
                <td className="muted">{account.access_key}</td>
                <td>
                  <button
                    className="ghost"
                    onClick={() => removeAccount(account.name)}
                  >
                    删除
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="form-row" style={{ marginTop: 12 }}>
          <div>
            <label>名称</label>
            <input type="text" value={newName} onChange={(e) => setNewName(e.target.value)} />
          </div>
          <div>
            <label>access_key</label>
            <input type="password" value={newKey} onChange={(e) => setNewKey(e.target.value)} />
          </div>
        </div>
        <div className="actions" style={{ marginTop: 12 }}>
          <button onClick={addAccount} disabled={!newName || !newKey}>
            添加账号
          </button>
        </div>
      </div>
    </div>
  );
}
