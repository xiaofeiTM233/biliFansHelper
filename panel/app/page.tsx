// panel/app/page.tsx
"use client";

import { api } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import {
  Account,
  AccountMedals,
  AccountStatus,
  DAILY_FEED_MAX,
  LogItem,
  Room,
  Settings,
  TASK_LABELS,
  TASK_TYPES,
  isMaxLevel,
  medalLighting,
  roomStatus,
  summarize,
  taskFinished,
} from "@/lib/types";
import { Button, Card, Flex, Modal, Progress, Table, Tag, Typography, theme } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

type TaskKey = (typeof TASK_TYPES)[number];
type DetailKey = "live" | "progress" | "dist" | "medal";
// 任务分布弹窗按任务类型汇总成行，与房间无关
type DistRow = { type: TaskKey; done: number; pending: number; executed: number; intimacy: number };

// 三种任务各自的固有色，只用于区分任务类型，不表达状态
const TASK_COLORS: Record<TaskKey, string> = {
  sendDanmu: "#2f96f4",
  like: "#b37feb",
  watchLive: "#36cfc9",
};
// 状态色：正常、进行中、警告，与任务类型色互不混用
const COLOR_OK = "#95de64";
const COLOR_ACTIVE = "#ffc53d";
const COLOR_WARN = "#ffa940";

const MEDAL_WALL_URL = "https://live.bilibili.com/p/html/live-fansmedal-wall/";
// 任务类型到 /api/status 字段名的映射
const TASK_PARAM: Record<TaskKey, "danmaku" | "like" | "watch"> = { sendDanmu: "danmaku", like: "like", watchLive: "watch" };

function avatarText(name: string): string {
  return (name || "?").slice(0, 1);
}

// 房间维度的任务完成度：三项全完成为已完成，一项未完成为未开始，其余为进行中
function roomTaskStage(room: Room, settings: Settings | null): "done" | "part" | "none" | "skipped" {
  const status = roomStatus(room, settings);
  if (status !== "pending") return status === "done" ? "done" : "skipped";
  const doneCount = TASK_TYPES.filter((type) => taskFinished(room, type)).length;
  return doneCount === 0 ? "none" : "part";
}

function Segment({ parts }: { parts: { percent: number; color: string; rest?: boolean }[] }) {
  return (
    <div className="dash-seg" aria-hidden>
      {parts.map((part, index) => (
        <i
          key={index}
          className={part.rest ? "is-rest" : undefined}
          style={{ width: `${part.percent}%`, background: part.color }}
        />
      ))}
    </div>
  );
}

function Legend({ items }: { items: { label: string; color: string; rest?: boolean }[] }) {
  return (
    <div style={{ fontSize: 13, lineHeight: "20px", color: "var(--ant-color-text-tertiary)", whiteSpace: "nowrap", overflow: "hidden" }}>
      {items.map((item) => (
        <span key={item.label} className="dash-legend">
          <i className={item.rest ? "is-rest" : undefined} style={item.rest ? undefined : { background: item.color }} />
          {item.label}
        </span>
      ))}
    </div>
  );
}

function KpiCard({
  detailKey,
  label,
  value,
  unit,
  segment,
  legend,
  onOpen,
}: {
  detailKey: DetailKey;
  label: string;
  value: ReactNode;
  unit?: string;
  segment: ReactNode;
  legend: ReactNode;
  onOpen: (key: DetailKey) => void;
}) {
  return (
    <Card
      className="dash-kpi"
      size="small"
      styles={{ body: { padding: "18px 24px", display: "flex", flexDirection: "column", gap: 1 } }}
      tabIndex={0}
      role="button"
      aria-haspopup="dialog"
      onClick={() => onOpen(detailKey)}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onOpen(detailKey);
        }
      }}
    >
      <Flex align="center" justify="space-between" gap={8}>
        <span style={{ fontSize: 16, fontWeight: 500, color: "var(--ant-color-text-secondary)", lineHeight: "24px" }}>{label}</span>
        <span className="dash-kpi-more">详情 ›</span>
      </Flex>
      <div style={{ fontSize: 34, fontWeight: 600, lineHeight: "42px", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
        {value}
        {unit ? <span style={{ fontSize: 16, fontWeight: 400, color: "var(--ant-color-text-tertiary)", marginLeft: 3 }}>{unit}</span> : null}
      </div>
      {segment}
      {legend}
    </Card>
  );
}

function TaskRow({
  color,
  name,
  done,
  total,
  meta,
}: {
  color: string;
  name: string;
  done: number;
  total: number;
  meta: ReactNode;
}) {
  const percent = total ? (done / total) * 100 : 0;
  return (
    <div className="dash-task-row">
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontSize: 16, whiteSpace: "nowrap" }}>
        <i className="dash-dot" style={{ background: color }} />
        {name}
      </span>
      <span style={{ fontSize: 15, color: "var(--ant-color-text-secondary)", fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
        {done}/{total}
      </span>
      <Progress percent={percent} showInfo={false} size={["100%", 6]} strokeColor={color} style={{ margin: 0 }} />
      <span style={{ fontSize: 14, color: "var(--ant-color-text-tertiary)", whiteSpace: "nowrap", textAlign: "right" }}>{meta}</span>
    </div>
  );
}

function MetaItem({ children }: { children: ReactNode }) {
  return (
    <span className="dash-meta-item">
      {children}
    </span>
  );
}

function DetailStat({ n, u, t, color, rest }: { n: number; u: string; t: string; color?: string; rest?: boolean }) {
  return (
    <div className="dash-detail-stat">
      <div className="n">
        {n}
        <small>{u}</small>
      </div>
      <div className="t">
        <i className={rest ? "is-rest" : undefined} style={rest ? undefined : { background: color }} />
        {t}
      </div>
    </div>
  );
}

function Pill({ tone, children }: { tone: "ok" | "active" | "warn" | "rest"; children: ReactNode }) {
  const palette = {
    ok: { background: "rgba(149, 222, 100, 0.16)", color: COLOR_OK },
    active: { background: "rgba(255, 197, 61, 0.16)", color: COLOR_ACTIVE },
    warn: { background: "rgba(255, 169, 64, 0.16)", color: COLOR_WARN },
    rest: { background: "var(--ant-color-fill-tertiary)", color: "var(--ant-color-text-tertiary)" },
  };
  return (
    <Tag style={{ marginInlineEnd: 0, background: palette[tone].background, color: palette[tone].color, borderColor: "transparent" }}>
      {children}
    </Tag>
  );
}

const STAGE_META: Record<"done" | "part" | "none" | "skipped", { label: string; tone: "ok" | "active" | "warn" | "rest" }> = {
  done: { label: "已完成", tone: "ok" },
  part: { label: "进行中", tone: "active" },
  none: { label: "未开始", tone: "rest" },
  skipped: { label: "已跳过", tone: "rest" },
};

export default function DashboardPage() {
  const router = useRouter();
  const { token } = theme.useToken();
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [status, setStatus] = useState<AccountStatus[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [logs, setLogs] = useState<LogItem[]>([]);
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const [detail, setDetail] = useState<DetailKey | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [medalsData, accountsData, statusData, settingsData, logData] = await Promise.all([
        api<AccountMedals[]>("/api/medals"),
        api<Account[]>("/api/accounts"),
        api<AccountStatus[]>("/api/status"),
        api<Settings>("/api/settings"),
        api<LogItem[]>("/api/logs?n=8"),
      ]);
      setMedals(medalsData);
      setAccounts(accountsData);
      setStatus(statusData);
      setSettings(settingsData);
      setLogs(logData.slice().reverse());
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  // 实时通道可用时只靠 state 与 snapshot 事件触发重拉，不再定时轮询
  const realtime = useRealtime((event) => {
    if (event.type === "snapshot" || event.type === "state") void refresh();
  });

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // 实时通道断开或不可用期间退回定时轮询
  useEffect(() => {
    if (realtime) return;
    const timer = setInterval(() => void refresh(), 5000);
    return () => clearInterval(timer);
  }, [realtime, refresh]);

  const manualRefresh = async () => {
    setRefreshing(true);
    await refresh();
    setRefreshing(false);
  };

  const allRooms = useMemo(() => medals.flatMap((item) => item.rooms), [medals]);
  const summary = useMemo(() => summarize(allRooms), [allRooms]);
  const effectiveRooms = useMemo(() => allRooms.filter((room) => !isMaxLevel(room)), [allRooms]);

  // 四个维度都从房间列表推导，保证卡片与弹窗口径一致
  const liveCount = summary.live;
  const stageCounts = useMemo(() => {
    const counts = { done: 0, part: 0, none: 0 };
    effectiveRooms.forEach((room) => {
      const stage = roomTaskStage(room, settings);
      if (stage === "done" || stage === "part" || stage === "none") counts[stage] += 1;
    });
    return counts;
  }, [effectiveRooms, settings]);
  const lightingCounts = useMemo(() => {
    const counts = { lit: 0, half: 0, gray: 0 };
    allRooms.forEach((room) => {
      const lighting = medalLighting(room);
      if (lighting === "点亮") counts.lit += 1;
      else if (lighting === "半灰") counts.half += 1;
      else counts.gray += 1;
    });
    return counts;
  }, [allRooms]);

  const executedByType: Record<TaskKey, number> = {
    sendDanmu: status.reduce((sum, item) => sum + (item.danmaku_done ?? 0), 0),
    like: status.reduce((sum, item) => sum + (item.like_done ?? 0), 0),
    watchLive: status.reduce((sum, item) => sum + (item.watch_done ?? 0), 0),
  };
  const executedTotal = TASK_TYPES.reduce((sum, type) => sum + executedByType[type], 0);
  // 任务分布按房间计的完成数折算亲密度，每个房间每类任务满额 10 点，与任务面板每日上限一致
  const intimacyByType: Record<TaskKey, number> = {
    sendDanmu: summary.doneByType.sendDanmu * 10,
    like: summary.doneByType.like * 10,
    watchLive: summary.doneByType.watchLive * 10,
  };
  const intimacyTotal = TASK_TYPES.reduce((sum, type) => sum + intimacyByType[type], 0);
  const pendingByType: Record<TaskKey, number> = {
    sendDanmu: status.reduce((sum, item) => sum + item.pending_danmaku, 0),
    like: status.reduce((sum, item) => sum + item.pending_like, 0),
    watchLive: status.reduce((sum, item) => sum + item.pending_watch, 0),
  };

  const pct = (n: number, d: number) => (d ? (n / d) * 100 : 0);

  const detailDefs: Record<
    DetailKey,
    | { kind: "rooms"; title: string; desc: string; stats: ReactNode; section: string; hint: string; columns: ColumnsType<Room>; rows: Room[] }
    | { kind: "dist"; title: string; desc: string; stats: ReactNode; section: string; hint: string; columns: ColumnsType<DistRow>; rows: DistRow[] }
  > = {
    live: {
      kind: "rooms",
      title: "直播状态",
      desc: `${allRooms.length} 个勋章对应房间的开播情况，每 5 秒自动刷新`,
      stats: (
        <DetailStatGrid>
          <DetailStat n={liveCount} u="个" t="直播中" color={COLOR_ACTIVE} />
          <DetailStat n={allRooms.length - liveCount} u="个" t="未开播" rest />
        </DetailStatGrid>
      ),
      section: "开播中的房间",
      hint: "点赞与观看仅对开播房间执行",
      columns: [
        { title: "房间", dataIndex: "nick", key: "nick" },
        { title: "主播 uid", dataIndex: "anchor_id", key: "anchor_id" },
        { title: "今日亲密度", key: "feed", render: (_: unknown, room: Room) => `${room.today_feed}/${DAILY_FEED_MAX}` },
        { title: "状态", key: "status", render: () => <Pill tone="active">直播中</Pill> },
      ],
      rows: allRooms.filter((room) => room.live_status === 1),
    },
    progress: {
      kind: "rooms",
      title: "任务进度",
      desc: "按房间统计今日弹幕、点赞、观看三项任务的完成情况，满级勋章不计",
      stats: (
        <DetailStatGrid>
          <DetailStat n={stageCounts.done} u="个" t="已完成" color={COLOR_OK} />
          <DetailStat n={stageCounts.part} u="个" t="进行中" color={COLOR_ACTIVE} />
          <DetailStat n={stageCounts.none} u="个" t="未开始" rest />
        </DetailStatGrid>
      ),
      section: "进行中的房间",
      hint: `已完成 ${stageCounts.done} 个未列出`,
      columns: [
        { title: "房间", dataIndex: "nick", key: "nick" },
        ...TASK_TYPES.map((type) => ({
          title: TASK_LABELS[type],
          key: type,
          render: (_: unknown, room: Room) => {
            const stage = roomTaskStage(room, settings);
            const tone = stage === "done" ? "ok" : stage === "part" ? "active" : "rest";
            const done = room.tasks[type]?.done;
            return <Pill tone={done ? "ok" : tone === "ok" ? "rest" : tone}>{done ? "已完成" : STAGE_META[stage].label}</Pill>;
          },
        })),
      ],
      rows: effectiveRooms.filter((room) => roomTaskStage(room, settings) === "part"),
    },
    dist: {
      kind: "dist",
      title: "任务分布",
      desc: "今日已完成任务折算的亲密度，每个房间每类任务满额 10 点",
      stats: (
        <DetailStatGrid>
          {TASK_TYPES.map((type) => (
            <DetailStat key={type} n={intimacyByType[type]} u="点" t={TASK_LABELS[type]} color={TASK_COLORS[type]} />
          ))}
        </DetailStatGrid>
      ),
      section: "按任务类型",
      hint: `满额 ${effectiveRooms.length * 10} 点 / 类`,
      columns: [
        { title: "任务类型", dataIndex: "type", key: "type", render: (type: TaskKey) => TASK_LABELS[type] },
        { title: "已完成房间", dataIndex: "done", key: "done", align: "right" },
        { title: "待做房间", dataIndex: "pending", key: "pending", align: "right" },
        { title: "今日执行", key: "executed", align: "right", render: (_: unknown, row: DistRow) => `${row.executed} 次` },
        { title: "亲密度", key: "intimacy", align: "right", render: (_: unknown, row: DistRow) => `${row.intimacy} 点` },
      ],
      rows: TASK_TYPES.map((type) => ({
        type,
        done: summary.doneByType[type],
        pending: pendingByType[type],
        executed: executedByType[type],
        intimacy: intimacyByType[type],
      })),
    },
    medal: {
      kind: "rooms",
      title: "勋章状态",
      desc: `${allRooms.length} 个勋章的点亮情况，全灰勋章跳过所有任务`,
      stats: (
        <DetailStatGrid>
          <DetailStat n={lightingCounts.lit} u="个" t="点亮" color={COLOR_OK} />
          <DetailStat n={lightingCounts.half} u="个" t="半灰" color={COLOR_WARN} />
          <DetailStat n={lightingCounts.gray} u="个" t="全灰" rest />
        </DetailStatGrid>
      ),
      section: "非正常点亮的勋章",
      hint: `点亮 ${lightingCounts.lit} 个未列出`,
      columns: [
        { title: "房间", dataIndex: "nick", key: "nick" },
        { title: "等级", key: "level", render: (_: unknown, room: Room) => `Lv.${room.medal_level}` },
        {
          title: "储值",
          key: "storage",
          render: (_: unknown, room: Room) =>
            room.reach_free_limit ? "储值已满" : room.free_intimacy > 0 ? `已存 ${room.free_intimacy}` : "未存",
        },
        {
          title: "状态",
          key: "lighting",
          render: (_: unknown, room: Room) => {
            const lighting = medalLighting(room);
            return <Pill tone={lighting === "半灰" ? "warn" : "rest"}>{lighting}</Pill>;
          },
        },
      ],
      rows: allRooms.filter((room) => medalLighting(room) !== "点亮"),
    },
  };

  const openTasks = () => router.push("/tasks");
  const activeDetail = detail ? detailDefs[detail] : null;

  return (
    <Flex vertical gap={0}>
      <Flex justify="flex-end" align="center" gap={8} style={{ marginBottom: 16 }}>
        <Button loading={refreshing} onClick={manualRefresh}>
          刷新
        </Button>
        <Button type="primary" onClick={openTasks}>
          任务面板
        </Button>
      </Flex>

      {error && (
        <Card size="small" style={{ marginBottom: 16 }} styles={{ body: { padding: "12px 16px" } }}>
          <Typography.Text type="danger">连接后端失败：{error}</Typography.Text>
        </Card>
      )}
      {!error && medals.length === 0 && (
        <Card size="small" style={{ marginBottom: 16 }} styles={{ body: { padding: "12px 16px" } }}>
          <Flex align="center" gap={12} wrap>
            <Typography.Text type="secondary">还没有账号，先到设置页添加账号。</Typography.Text>
            <Button size="small" onClick={() => router.push("/settings")}>
              前往设置
            </Button>
          </Flex>
        </Card>
      )}

      <section className="dash-kpi-grid" aria-label="核心指标">
        <KpiCard
          detailKey="live"
          label="直播状态"
          value={liveCount}
          unit={`/ ${allRooms.length}`}
          segment={
            <Segment
              parts={[
                { percent: pct(liveCount, allRooms.length), color: COLOR_ACTIVE },
                { percent: pct(allRooms.length - liveCount, allRooms.length), color: "", rest: true },
              ]}
            />
          }
          legend={
            <Legend
              items={[
                { label: `直播中 ${liveCount}`, color: COLOR_ACTIVE },
                { label: `未开播 ${allRooms.length - liveCount}`, color: "", rest: true },
              ]}
            />
          }
          onOpen={setDetail}
        />
        <KpiCard
          detailKey="progress"
          label="任务进度"
          value={stageCounts.done}
          unit={`/ ${effectiveRooms.length}`}
          segment={
            <Segment
              parts={[
                { percent: pct(stageCounts.done, effectiveRooms.length), color: COLOR_OK },
                { percent: pct(stageCounts.part, effectiveRooms.length), color: COLOR_ACTIVE },
                { percent: pct(stageCounts.none, effectiveRooms.length), color: "", rest: true },
              ]}
            />
          }
          legend={
            <Legend
              items={[
                { label: `已完成 ${stageCounts.done}`, color: COLOR_OK },
                { label: `进行中 ${stageCounts.part}`, color: COLOR_ACTIVE },
                { label: `未开始 ${stageCounts.none}`, color: "", rest: true },
              ]}
            />
          }
          onOpen={setDetail}
        />
        <KpiCard
          detailKey="dist"
          label="任务分布"
          value={intimacyTotal}
          unit="点"
          segment={
            <Segment
              parts={TASK_TYPES.map((type) => ({
                percent: intimacyTotal ? pct(intimacyByType[type], intimacyTotal) : 100 / TASK_TYPES.length,
                color: TASK_COLORS[type],
              }))}
            />
          }
          legend={
            <Legend items={TASK_TYPES.map((type) => ({ label: `${TASK_LABELS[type]} ${intimacyByType[type]}`, color: TASK_COLORS[type] }))} />
          }
          onOpen={setDetail}
        />
        <KpiCard
          detailKey="medal"
          label="勋章状态"
          value={lightingCounts.lit}
          unit={`/ ${allRooms.length}`}
          segment={
            <Segment
              parts={[
                { percent: pct(lightingCounts.lit, allRooms.length), color: COLOR_OK },
                { percent: pct(lightingCounts.half, allRooms.length), color: COLOR_WARN },
                { percent: pct(lightingCounts.gray, allRooms.length), color: "", rest: true },
              ]}
            />
          }
          legend={
            <Legend
              items={[
                { label: `点亮 ${lightingCounts.lit}`, color: COLOR_OK },
                { label: `半灰 ${lightingCounts.half}`, color: COLOR_WARN },
                { label: `全灰 ${lightingCounts.gray}`, color: "", rest: true },
              ]}
            />
          }
          onOpen={setDetail}
        />
      </section>

      <div className={medals.length === 0 ? "dash-main-grid is-solo" : "dash-main-grid"}>
        {medals.length > 0 && (
          <div className="dash-main-accounts">
            {medals.map((account) => {
              const accountStatus = status.find((item) => item.account === account.account);
              const accountSummary = summarize(account.rooms);
              const accountEffective = account.rooms.filter((room) => !isMaxLevel(room)).length;
              const totalTasks = accountEffective * TASK_TYPES.length;
              const doneTasks = TASK_TYPES.reduce((sum, type) => sum + accountSummary.doneByType[type], 0);
              const executed = accountStatus ? (accountStatus.danmaku_done ?? 0) + (accountStatus.like_done ?? 0) + (accountStatus.watch_done ?? 0) : 0;
              const intimacy = doneTasks * 10;
              const accountUid = accounts.find((item) => item.name === account.account)?.uid;
              const medalWallUrl = accountUid ? `${MEDAL_WALL_URL}?tid=${accountUid}` : MEDAL_WALL_URL;
              return (
                <Card
                  key={account.account}
                  size="small"
                  styles={{ body: { padding: 0 } }}
                  title={
                    <Flex align="center" gap={10}>
                      <span
                        style={{
                          width: 36,
                          height: 36,
                          borderRadius: "50%",
                          display: "grid",
                          placeItems: "center",
                          flexShrink: 0,
                          fontSize: 14,
                          fontWeight: 600,
                          background: "#3b5bdb",
                          color: "#fff",
                        }}
                      >
                        {avatarText(account.account)}
                      </span>
                      <span style={{ fontSize: 18, fontWeight: 600 }}>{account.account}</span>
                      <span style={{ fontSize: 13, color: "var(--ant-color-text-tertiary)", fontVariantNumeric: "tabular-nums" }}>
                        {accountUid ? `uid ${accountUid}` : ""}
                      </span>
                    </Flex>
                  }
                  extra={
                    <a
                      href={medalWallUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={accountUid ? "在 B 站查看粉丝勋章墙" : "在 B 站查看粉丝勋章墙（未获取到 uid）"}
                      style={{ color: "var(--ant-color-text-tertiary)", fontSize: 13, display: "inline-flex", alignItems: "center", gap: 4 }}
                    >
                      {account.rooms.length} 个牌子
                      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
                        <path d="M15 3h6v6" />
                        <path d="M10 14L21 3" />
                      </svg>
                    </a>
                  }
                >
                  <div className="dash-acct-body">
                    <div style={{ width: 160, flexShrink: 0, display: "flex", justifyContent: "center" }}>
                      <Progress type="dashboard" percent={totalTasks ? Math.round((doneTasks / totalTasks) * 100) : 0} size={160} strokeWidth={9} strokeColor={COLOR_OK} />
                    </div>
                    <div className="dash-task-panel">
                      {TASK_TYPES.map((type) => (
                        <TaskRow
                          key={type}
                          color={TASK_COLORS[type]}
                          name={TASK_LABELS[type]}
                          done={accountSummary.doneByType[type]}
                          total={accountEffective}
                          meta={
                            <>
                              <MetaItem>
                                未完成 <b>{accountStatus ? accountStatus[`pending_${TASK_PARAM[type]}`] : accountEffective - accountSummary.doneByType[type]}</b> 个
                              </MetaItem>
                              <MetaItem>
                                执行 <b>{accountStatus ? accountStatus[`${TASK_PARAM[type]}_done`] : 0}</b> 轮
                              </MetaItem>
                            </>
                          }
                        />
                      ))}
                      <TaskRow
                        color={COLOR_OK}
                        name="任务"
                        done={doneTasks}
                        total={totalTasks}
                        meta={
                          <MetaItem>
                            剩余 <b>{accountStatus ? accountStatus.pending : totalTasks - doneTasks}</b> 个任务
                          </MetaItem>
                        }
                      />
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 24px", borderTop: "1px solid var(--ant-color-split)", fontSize: 13, color: "var(--ant-color-text-tertiary)" }}>
                    <span>今日已执行 {executed} 次任务，获取亲密度 {intimacy} 点</span>
                    <Button size="small" type="link" onClick={openTasks} style={{ padding: 0 }}>
                      查看任务面板 →
                    </Button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}

        <Card size="small" title="最近日志" styles={{ body: { padding: "12px 24px" } }} extra={<Button size="small" type="link" onClick={() => router.push("/logs")} style={{ padding: 0 }}>全部日志</Button>}>
          {logs.length === 0 ? (
            <Typography.Text type="secondary">暂无日志</Typography.Text>
          ) : (
            <div>
              {logs.map((log, index) => (
                <div
                  key={`${log.time}-${index}`}
                  style={{
                    display: "flex",
                    alignItems: "baseline",
                    gap: 12,
                    padding: index === 0 ? "0 0 6px" : "6px 0",
                    borderTop: index === 0 ? "none" : "1px solid var(--ant-color-split)",
                    fontSize: 14,
                    minWidth: 0,
                  }}
                >
                  <span className="mono" style={{ width: 68, flexShrink: 0, fontSize: 13, color: "var(--ant-color-text-tertiary)" }}>
                    {log.time.slice(11)}
                  </span>
                  <span style={{ minWidth: 0, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{log.message}</span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Modal
        open={!!activeDetail}
        title={
          <>
            <div style={{ fontSize: 16, fontWeight: 600 }}>{activeDetail?.title}</div>
            {activeDetail ? <div style={{ fontSize: 13, fontWeight: 400, color: "var(--ant-color-text-tertiary)", marginTop: 4 }}>{activeDetail.desc}</div> : null}
          </>
        }
        width={640}
        onCancel={() => setDetail(null)}
        footer={
          <>
            <Button onClick={() => setDetail(null)}>关闭</Button>
            <Button type="primary" onClick={() => { setDetail(null); openTasks(); }}>
              前往任务面板
            </Button>
          </>
        }
        styles={{ body: { maxHeight: "calc(100vh - 260px)", overflowY: "auto" } }}
      >
        {activeDetail ? (
          <>
            {activeDetail.stats}
            <Flex align="center" justify="space-between" gap={12} style={{ margin: "4px 0 8px", fontSize: 14, fontWeight: 600 }}>
              <span>{activeDetail.section}</span>
              <span style={{ fontSize: 12, fontWeight: 400, color: "var(--ant-color-text-tertiary)" }}>{activeDetail.hint}</span>
            </Flex>
            {activeDetail.kind === "dist" ? (
              <Table<DistRow>
                size="small"
                rowKey="type"
                pagination={false}
                columns={activeDetail.columns}
                dataSource={activeDetail.rows}
                locale={{ emptyText: "暂无数据" }}
              />
            ) : (
              <Table<Room>
                size="small"
                rowKey={(row) => String(row.anchor_id)}
                pagination={false}
                columns={activeDetail.columns}
                dataSource={activeDetail.rows}
                locale={{ emptyText: "暂无数据" }}
              />
            )}
          </>
        ) : null}
      </Modal>
    </Flex>
  );
}

function DetailStatGrid({ children }: { children: ReactNode }) {
  const count = useMemo(() => (Array.isArray(children) ? children.filter(Boolean).length : 1), [children]);
  return (
    <div style={{ display: "grid", gridTemplateColumns: `repeat(${count}, minmax(0, 1fr))`, gap: 8, marginBottom: 16 }}>{children}</div>
  );
}
