"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "@/lib/api";

type TaskProgress = { done: boolean; got: number; limit: number };

type Room = {
  room_id: number;
  anchor_id: number;
  nick: string;
  medal_level: number;
  today_feed: number;
  intimacy: number;
  next_intimacy: number;
  reach_free_limit: boolean;
  live_status: number;
  tasks: Record<string, TaskProgress>;
};

type AccountMedals = { account: string; rooms: Room[] };

type AccountStatus = {
  account: string;
  rooms: number;
  pending: number;
  pending_danmaku: number;
  pending_like: number;
  pending_watch: number;
};

const TASK_LABELS: Record<string, string> = {
  sendDanmu: "弹幕",
  like: "点赞",
  watchLive: "观看",
};

function TaskCell({ room, type }: { room: Room; type: string }) {
  const progress = room.tasks[type];
  if (!progress) return <td className="muted">-</td>;
  if (progress.done) {
    return <td className="done">✓ 满</td>;
  }
  return (
    <td className="pending">
      {progress.got}/{progress.limit}
    </td>
  );
}

export default function Home() {
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [status, setStatus] = useState<AccountStatus[]>([]);
  const [error, setError] = useState("");

  const refresh = useCallback(async () => {
    try {
      const [medalsData, statusData] = await Promise.all([
        api<AccountMedals[]>("/api/medals"),
        api<AccountStatus[]>("/api/status"),
      ]);
      setMedals(medalsData);
      setStatus(statusData);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);

  const triggerRound = async () => {
    await api("/api/tasks/run", { method: "POST" });
    refresh();
  };

  return (
    <div>
      <div className="actions" style={{ marginBottom: 16 }}>
        <h1>任务面板</h1>
        <button onClick={triggerRound}>立即执行一轮</button>
        <span className="muted">每 5 秒自动刷新</span>
      </div>
      {error && <div className="card">连接后端失败：{error}</div>}

      {status.map((stat) => (
        <div key={stat.account} className="card">
          <div className="status-grid">
            <div className="stat">
              <div className="num">{stat.rooms}</div>
              <div className="label">粉丝牌（{stat.account}）</div>
            </div>
            <div className="stat">
              <div className="num">{stat.pending}</div>
              <div className="label">待做房间</div>
            </div>
            <div className="stat">
              <div className="num">{stat.pending_danmaku}</div>
              <div className="label">待弹幕</div>
            </div>
            <div className="stat">
              <div className="num">{stat.pending_like}</div>
              <div className="label">待点赞</div>
            </div>
            <div className="stat">
              <div className="num">{stat.pending_watch}</div>
              <div className="label">待观看</div>
            </div>
          </div>
        </div>
      ))}

      {medals.map((account) => (
        <div key={account.account} className="card">
          <h2>{account.account}</h2>
          <table>
            <thead>
              <tr>
                <th>主播</th>
                <th>房间</th>
                <th>牌子等级</th>
                <th>今日亲密度</th>
                <th>亲密度</th>
                <th>开播</th>
                {Object.entries(TASK_LABELS).map(([key, label]) => (
                  <th key={key}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {account.rooms
                .sort((a, b) => b.today_feed - a.today_feed || a.nick.localeCompare(b.nick))
                .map((room) => (
                  <tr key={room.room_id}>
                    <td>{room.nick}</td>
                    <td className="muted">{room.room_id}</td>
                    <td>Lv.{room.medal_level}</td>
                    <td>
                      {room.today_feed}
                      {room.reach_free_limit && (
                        <span className="done">（免费已满）</span>
                      )}
                    </td>
                    <td className="muted">
                      {room.intimacy}/{room.next_intimacy}
                    </td>
                    <td>
                      {room.live_status === 1 ? (
                        <span className="live">直播中</span>
                      ) : (
                        <span className="muted">未播</span>
                      )}
                    </td>
                    <TaskCell room={room} type="sendDanmu" />
                    <TaskCell room={room} type="like" />
                    <TaskCell room={room} type="watchLive" />
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
