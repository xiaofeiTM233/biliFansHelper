"use client";

import { api } from "@/lib/api";
import {
  AccountMedals,
  AccountStatus,
  LogItem,
  Room,
  Settings,
  TASK_LABELS,
  TASK_TYPES,
  isMaxLevel,
  nextDanmakuTime,
  roomStatus,
  summarize,
} from "@/lib/types";
import { Button, Card, Flex, Progress, Tag, Typography, theme } from "antd";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

function StatCard({
  title,
  value,
  suffix,
  sub,
  accent,
  percent,
}: {
  title: string;
  value: React.ReactNode;
  suffix?: string;
  sub?: string;
  accent?: boolean;
  percent?: number;
}) {
  const { token } = theme.useToken();
  return (
    <Card size="small" styles={{ body: { padding: "16px 20px" } }}>
      <Typography.Text type="secondary" style={{ fontSize: 14 }}>
        {title}
      </Typography.Text>
      <div style={{ display: "flex", alignItems: "baseline", gap: 2, marginTop: 4 }}>
        <span
          style={{
            fontSize: 26,
            fontWeight: 600,
            lineHeight: 1.3,
            fontVariantNumeric: "tabular-nums",
            color: accent ? token.colorPrimary : token.colorText,
          }}
        >
          {value}
        </span>
        {suffix && (
          <span style={{ fontSize: 14, color: token.colorTextTertiary }}>{suffix}</span>
        )}
      </div>
      {typeof percent === "number" && (
        <Progress percent={percent} showInfo={false} size="small" style={{ margin: "8px 0 4px" }} />
      )}
      {sub && (
        <div style={{ marginTop: 4 }}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {sub}
          </Typography.Text>
        </div>
      )}
    </Card>
  );
}

function SummaryItem({
  label,
  value,
  accent,
}: {
  label: string;
  value: React.ReactNode;
  accent?: boolean;
}) {
  const { token } = theme.useToken();
  return (
    <div
      style={{
        background: token.colorFillAlter,
        border: `1px solid ${token.colorBorderSecondary}`,
        borderRadius: 6,
        padding: "10px 12px",
        display: "flex",
        flexDirection: "column",
        gap: 2,
      }}
    >
      <span style={{ fontSize: 12, color: token.colorTextTertiary }}>{label}</span>
      <span
        style={{
          fontSize: 20,
          fontWeight: 600,
          lineHeight: 1.4,
          fontVariantNumeric: "tabular-nums",
          color: accent ? token.colorPrimary : token.colorText,
        }}
      >
        {value}
      </span>
    </div>
  );
}

function TaskProgressBlock({
  label,
  done,
  total,
  pending,
  extra,
}: {
  label: string;
  done: number;
  total: number;
  pending: number;
  extra?: React.ReactNode;
}) {
  const percent = total ? Math.round((done / total) * 1000) / 10 : 0;
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
      <Flex justify="space-between" align="baseline" gap={8}>
        <span style={{ fontSize: 13 }}>{label}</span>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {done}/{total} 完成
        </Typography.Text>
      </Flex>
      <Progress percent={percent} showInfo={false} size="small" style={{ margin: 0 }} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        待 {pending} 个房间
      </Typography.Text>
      {extra && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          {extra}
        </Typography.Text>
      )}
    </div>
  );
}

function AccountOverviewCard({
  account,
  status,
  settings,
  nextTime,
  onOpenTasks,
}: {
  account: AccountMedals;
  status?: AccountStatus;
  settings: Settings | null;
  nextTime: { time: string; hint: string } | null;
  onOpenTasks: () => void;
}) {
  const { token } = theme.useToken();
  const summary = summarize(account.rooms);
  const pendingByType: Record<string, number> = {
    sendDanmu: status?.pending_danmaku ?? 0,
    like: status?.pending_like ?? 0,
    watchLive: status?.pending_watch ?? 0,
  };
  // 各任务今日由本工具执行完成的次数，与上方按房间计的完成数并列展示
  const executedByType: Record<string, string> = {
    sendDanmu: `今日完成 ${status?.danmaku_done ?? 0} 次 · 发送 ${status?.danmaku_sent ?? 0} 条`,
    like: `今日完成 ${status?.like_done ?? 0} 次`,
    watchLive: `今日完成 ${status?.watch_done ?? 0} 次`,
  };

  return (
    <Card
      size="small"
      title={
        <Flex align="center" gap={8}>
          <span>{account.account}</span>
          {summary.live > 0 && <Tag color="processing">{summary.live} 个直播中</Tag>}
        </Flex>
      }
      extra={
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {summary.roomCount} 个牌子 · 待做 {status?.pending ?? 0}
        </Typography.Text>
      }
      styles={{ body: { padding: "16px 20px" } }}
    >
      <div className="acct-summary">
        <SummaryItem label="今日完成" value={`${summary.doneTasks} / ${summary.totalTasks}`} />
        <SummaryItem label="直播中" value={summary.live} />
        <SummaryItem label="待做房间" value={status?.pending ?? 0} accent />
        <SummaryItem
          label="正在观看"
          value={
            status?.watching ? (
              <>
                {status.watching_room || status.watching}
                {status.watch_queue > 0 && (
                  <Typography.Text type="secondary" style={{ fontSize: 13 }}>
                    {" "}排队 {status.watch_queue}
                  </Typography.Text>
                )}
              </>
            ) : (
              0
            )
          }
        />
      </div>
      <div className="task-grid">
        {TASK_TYPES.map((type) => (
          <TaskProgressBlock
            key={type}
            label={TASK_LABELS[type]}
            done={summary.doneByType[type]}
            total={summary.effectiveCount}
            pending={pendingByType[type]}
            extra={executedByType[type]}
          />
        ))}
      </div>
      <Flex
        justify="space-between"
        align="center"
        gap={12}
        style={{
          marginTop: 16,
          paddingTop: 12,
          borderTop: `1px solid ${token.colorBorderSecondary}`,
        }}
      >
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          下次弹幕时刻 {nextTime?.time ?? "--"}
        </Typography.Text>
        <Button size="small" onClick={onOpenTasks}>
          查看任务面板 →
        </Button>
      </Flex>
    </Card>
  );
}

export default function DashboardPage() {
  const router = useRouter();
  const { token } = theme.useToken();
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [status, setStatus] = useState<AccountStatus[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [syncedAt, setSyncedAt] = useState("");
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [now, setNow] = useState<Date | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [medalsData, statusData, settingsData, logData] = await Promise.all([
        api<AccountMedals[]>("/api/medals"),
        api<AccountStatus[]>("/api/status"),
        api<Settings>("/api/settings"),
        api<LogItem[]>("/api/logs?n=4"),
      ]);
      setMedals(medalsData);
      setStatus(statusData);
      setSettings(settingsData);
      setLogs(logData.slice().reverse());
      setSyncedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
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

  useEffect(() => {
    setNow(new Date());
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  const manualRefresh = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  const allRooms = useMemo(() => medals.flatMap((item) => item.rooms), [medals]);
  const summary = useMemo(() => summarize(allRooms), [allRooms]);
  const pendingTotal = useMemo(
    () => status.reduce((sum, item) => sum + item.pending, 0),
    [status]
  );
  const watchingTotal = useMemo(
    () => status.reduce((sum, item) => sum + (item.watching ?? 0), 0),
    [status]
  );
  const completedRooms = useMemo(
    () => allRooms.filter((room) => roomStatus(room, settings) === "done").length,
    [allRooms, settings]
  );
  const maxRooms = useMemo(() => allRooms.filter(isMaxLevel).length, [allRooms]);
  const pendingByType: Record<string, number> = {
    sendDanmu: status.reduce((sum, item) => sum + item.pending_danmaku, 0),
    like: status.reduce((sum, item) => sum + item.pending_like, 0),
    watchLive: status.reduce((sum, item) => sum + item.pending_watch, 0),
  };
  const completionPct = summary.totalTasks
    ? Math.round((summary.doneTasks / summary.totalTasks) * 100)
    : 0;
  // 挂机副标题：各账号正在观看的房间与排队数，用于核对同一时刻只有一个观看会话
  const watchingSub = useMemo(() => {
    const active = status.filter((item) => item.watching > 0);
    const queued = status.reduce((sum, item) => sum + (item.watch_queue ?? 0), 0);
    const rooms = active.map((item) => item.watching_room || "未知房间").join("、");
    if (!active.length) return queued ? `暂无会话 · 排队 ${queued} 个房间` : "暂无观看会话";
    return `${rooms}${queued ? ` · 排队 ${queued} 个房间` : ""}`;
  }, [status]);
  // 各任务今日由本工具执行完成的次数按账号求和，房间完成数沿用面板进度口径
  const executedTotal: Record<string, number> = {
    sendDanmu: status.reduce((sum, item) => sum + (item.danmaku_done ?? 0), 0),
    like: status.reduce((sum, item) => sum + (item.like_done ?? 0), 0),
    watchLive: status.reduce((sum, item) => sum + (item.watch_done ?? 0), 0),
  };
  const danmakuSentTotal = status.reduce((sum, item) => sum + (item.danmaku_sent ?? 0), 0);
  const nextTime = settings ? nextDanmakuTime(settings.danmaku_times, now) : null;
  const dateText = now
    ? `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
        now.getDate()
      ).padStart(2, "0")}`
    : "--";

  const scheduleRows: [string, string][] = [
    ["状态刷新间隔", settings ? `${settings.interval} 秒` : "--"],
    ["弹幕触发时刻", settings?.danmaku_times.join(" · ") || "--"],
    ["下一个弹幕时刻", nextTime ? `${nextTime.time}（${nextTime.hint}）` : "--"],
    ["观看心跳间隔", settings ? `${settings.watchinglive_cd} 秒` : "--"],
    ["上次同步", syncedAt || "--"],
  ];

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Flex align="center" gap={8} wrap="wrap">
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {dateText}
          </Typography.Text>
          <span className="sep" />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            {medals.length} 个账号
          </Typography.Text>
          <span className="sep" />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            上次同步 {syncedAt || "--"}
          </Typography.Text>
        </Flex>
        <Flex align="center" gap={8} wrap="wrap">
          <Button loading={refreshing} onClick={manualRefresh}>
            刷新
          </Button>
          <Button type="primary" onClick={() => router.push("/tasks")}>
            任务面板
          </Button>
        </Flex>
      </Flex>

      {error && (
        <Card size="small" styles={{ body: { padding: "12px 16px" } }}>
          <Typography.Text type="danger">连接后端失败：{error}</Typography.Text>
        </Card>
      )}
      {!error && medals.length === 0 && (
        <Card size="small" styles={{ body: { padding: "12px 16px" } }}>
          <Flex align="center" gap={12} wrap="wrap">
            <Typography.Text type="secondary">
              还没有账号，先到设置页添加账号。
            </Typography.Text>
            <Button size="small" onClick={() => router.push("/settings")}>
              前往设置
            </Button>
          </Flex>
        </Card>
      )}

      <div className="stat-grid">
        <StatCard title="粉丝牌总数" value={summary.roomCount} sub={`${medals.length} 个账号`} />
        <StatCard
          title="待做房间"
          value={pendingTotal}
          accent
          sub={`已完成 ${completedRooms} · 满级 ${maxRooms}`}
        />
        <StatCard
          title="直播中"
          value={summary.live}
          sub={`未播 ${Math.max(summary.roomCount - summary.live, 0)} 个房间`}
        />
        <StatCard title="正在挂机" value={watchingTotal} sub={watchingSub} />
        <StatCard
          title="弹幕完成"
          value={executedTotal.sendDanmu}
          suffix="次"
          sub={`${summary.doneByType.sendDanmu} 个房间已完成 · 已发送 ${danmakuSentTotal} 条`}
        />
        <StatCard
          title="点赞完成"
          value={executedTotal.like}
          suffix="次"
          sub={`${summary.doneByType.like} 个房间已完成`}
        />
        <StatCard
          title="观看完成"
          value={executedTotal.watchLive}
          suffix="次"
          sub={`${summary.doneByType.watchLive} 个房间已完成`}
        />
        <StatCard
          title="今日任务完成"
          value={
            <>
              {summary.doneTasks}
              <span style={{ fontSize: 14, fontWeight: 400, color: token.colorTextTertiary }}>
                /{summary.totalTasks}
              </span>
            </>
          }
          percent={completionPct}
          sub={`完成率 ${completionPct}%`}
        />
      </div>

      <div className="overview-grid">
        <div className="stack">
          {medals.map((account) => (
            <AccountOverviewCard
              key={account.account}
              account={account}
              status={status.find((item) => item.account === account.account)}
              settings={settings}
              nextTime={nextTime}
              onOpenTasks={() => router.push("/tasks")}
            />
          ))}
        </div>

        <div className="stack">
          <Card
            size="small"
            title="任务完成分布"
            extra={
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                按房间计 · 共 {summary.effectiveCount} 个有效房间
              </Typography.Text>
            }
            styles={{ body: { padding: "16px 20px" } }}
          >
            <Flex vertical gap={14}>
              {TASK_TYPES.map((type) => {
                const done = summary.doneByType[type];
                const percent = summary.effectiveCount
                  ? Math.round((done / summary.effectiveCount) * 1000) / 10
                  : 0;
                return (
                  <div key={type}>
                    <Flex justify="space-between" align="baseline" gap={8} style={{ marginBottom: 4 }}>
                      <span style={{ fontSize: 13 }}>{TASK_LABELS[type]}</span>
                      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                        {done}/{summary.effectiveCount} 完成 · 待 {pendingByType[type]}
                      </Typography.Text>
                    </Flex>
                    <Progress percent={percent} showInfo={false} size="small" style={{ margin: 0 }} />
                  </div>
                );
              })}
            </Flex>
          </Card>

          <Card
            size="small"
            title="调度信息"
            styles={{ body: { padding: "8px 20px" } }}
          >
            <Flex vertical>
              {scheduleRows.map(([label, value], index) => (
                <Flex
                  key={label}
                  justify="space-between"
                  gap={16}
                  style={{
                    padding: "8px 0",
                    borderBottom:
                      index === scheduleRows.length - 1
                        ? "none"
                        : `1px solid ${token.colorBorderSecondary}`,
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: token.colorTextTertiary, flexShrink: 0 }}>{label}</span>
                  <span style={{ textAlign: "right" }}>{value}</span>
                </Flex>
              ))}
            </Flex>
          </Card>

          <Card
            size="small"
            title="最近日志"
            extra={
              <Button size="small" type="link" onClick={() => router.push("/logs")}>
                全部日志
              </Button>
            }
            styles={{ body: { padding: "12px 20px" } }}
          >
            {logs.length === 0 ? (
              <Typography.Text type="secondary">暂无日志</Typography.Text>
            ) : (
              <Flex vertical>
                {logs.map((log, index) => (
                  <Flex
                    key={`${log.time}-${index}`}
                    align="baseline"
                    gap={10}
                    style={{
                      padding: "6px 0",
                      borderTop:
                        index === 0 ? "none" : `1px solid ${token.colorBorderSecondary}`,
                      fontSize: 13,
                    }}
                  >
                    <span
                      className="mono"
                      style={{
                        flexShrink: 0,
                        width: 64,
                        fontSize: 12,
                        color: token.colorTextTertiary,
                      }}
                    >
                      {log.time.slice(11)}
                    </span>
                    <span style={{ wordBreak: "break-word" }}>{log.message}</span>
                  </Flex>
                ))}
              </Flex>
            )}
          </Card>
        </div>
      </div>
    </Flex>
  );
}
