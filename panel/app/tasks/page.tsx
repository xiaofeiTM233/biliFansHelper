// panel/app/tasks/page.tsx
"use client";

import { api } from "@/lib/api";
import { useRealtime } from "@/lib/realtime";
import {
  AccountMedals,
  DAILY_FEED_MAX,
  Room,
  RoomStatus,
  Settings,
  TASK_LABELS,
  TASK_TYPES,
  avatarColor,
  medalLighting,
  roomStatus,
  taskFinished,
} from "@/lib/types";
import {
  Alert,
  App,
  Avatar,
  Badge,
  Button,
  Card,
  Dropdown,
  Empty,
  Flex,
  Input,
  Progress,
  Segmented,
  Table,
  Tabs,
  Tag,
  Tooltip,
  Typography,
  theme,
} from "antd";
import { CarryOutOutlined } from "@ant-design/icons";
import type { ColumnsType } from "antd/es/table";
import type { MenuProps } from "antd";
import { useCallback, useEffect, useMemo, useState, type Key, type ReactNode } from "react";
import { CARD_STYLES, CardTitle } from "../card";

const ALL_ACCOUNTS = "all";

const STATUS_META: Record<RoomStatus, { color: string; label: string; tip: string }> = {
  pending: { color: "processing", label: "待做", tip: "仍有任务未完成，等待执行" },
  done: { color: "success", label: "已完成", tip: "今日任务已全部完成" },
  skipped: { color: "default", label: "已跳过", tip: "未满足执行条件，跳过后续任务" },
};

const TASK_PARAM: Record<string, string> = {
  sendDanmu: "danmaku",
  like: "like",
  watchLive: "watch",
};

const TASK_ICON: Record<string, string> = {
  sendDanmu: "msg",
  like: "like",
  watchLive: "eye",
};

const RUN_LABELS: Record<string, string> = {
  all: "待做任务",
  danmaku: "弹幕任务",
  like: "点赞任务",
  watch: "观看任务",
};

type RunPayload = { task: string; account?: string; room_ids?: number[]; manual?: boolean };

type TaskRow = Room & { key: string; account: string };

const ICON_PATHS: Record<string, ReactNode> = {
  msg: <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />,
  like: (
    <>
      <path d="M7 10v12" />
      <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
    </>
  ),
  eye: (
    <>
      <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  check: <path d="M20 6 9 17l-5-5" />,
  down: <path d="m6 9 6 6 6-6" />,
  reload: (
    <>
      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
      <path d="M21 3v6h-6" />
    </>
  ),
  play: <path d="M6 4l14 8-14 8z" />,
  listPlus: (
    <>
      <path d="M11 12H3" />
      <path d="M16 6H3" />
      <path d="M16 18H3" />
      <path d="M18 9v6" />
      <path d="M15 12h6" />
    </>
  ),
  search: (
    <>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </>
  ),
};

function Icon({ name, size = 14 }: { name: string; size?: number }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ display: "block", flexShrink: 0 }}
    >
      {ICON_PATHS[name]}
    </svg>
  );
}

// 手动执行不按开播状态路由，只剩房间范围与配置开关两类限制；是否已做完只看工具自己的当日记录
function canRunTask(room: Room, type: string, settings: Settings | null): boolean {
  if (roomStatus(room, settings) !== "pending") return false;
  if (taskFinished(room, type)) return false;
  return true;
}

// 自动调度按开播状态路由：弹幕只在未开播时发，点赞只在开播时做；观看按顺序固定时长观看，不看开播状态
function autoRouted(room: Room, type: string): boolean {
  if (type === "sendDanmu") return room.live_status !== 1;
  if (type === "watchLive") return true;
  return room.live_status === 1;
}

function runnableTasks(room: Room, settings: Settings | null): string[] {
  return TASK_TYPES.filter((type) => canRunTask(room, type, settings));
}

// 任务列只显示进度圈，不可执行的原因放在悬浮提示与下拉菜单里
function taskHint(room: Room, type: string, settings: Settings | null): string {
  const progress = room.tasks[type];
  if (!progress) return "面板未拉取，执行前自动获取";
  if (progress.done) return "已完成";
  if (roomStatus(room, settings) !== "pending") return "该直播间已不执行任务";
  if (!autoRouted(room, type)) return "自动调度跳过，可手动执行";
  return "可执行";
}

function TaskCell({ room, type, settings }: { room: Room; type: string; settings: Settings | null }) {
  const { token } = theme.useToken();
  const progress = room.tasks[type];
  if (!progress) return <Typography.Text type="secondary">—</Typography.Text>;
  const percent = progress.limit ? Math.min(100, (progress.got / progress.limit) * 100) : 0;
  const done = progress.done;
  const failed = room.failed_tasks?.includes(type) ?? false;
  const blocked = !done && !failed && !canRunTask(room, type, settings);
  const color = failed
    ? token.colorError
    : done
      ? token.colorSuccess
      : blocked
        ? token.colorTextQuaternary
        : token.colorPrimary;
  return (
    <Tooltip
      title={`${TASK_LABELS[type]} ${progress.got}/${progress.limit} · ${
        failed ? "今日执行失败，可重新执行" : taskHint(room, type, settings)
      }`}
    >
      <Flex align="center" gap={8}>
        <Progress
          type="circle"
          size={20}
          strokeWidth={12}
          percent={percent}
          showInfo={false}
          strokeColor={color}
          strokeLinecap={percent === 0 ? "butt" : "round"}
          style={{ margin: 0, lineHeight: 1 }}
        />
        <Typography.Text
          style={{
            fontSize: 12,
            fontVariantNumeric: "tabular-nums",
            color: failed
              ? token.colorError
              : done
                ? token.colorSuccess
                : blocked
                  ? token.colorTextTertiary
                  : undefined,
          }}
        >
          {progress.got}/{progress.limit}
        </Typography.Text>
        {failed ? (
          <Tag color="error" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: "16px", padding: "0 4px" }}>
            失败
          </Tag>
        ) : null}
      </Flex>
    </Tooltip>
  );
}

function AnchorCell({ room }: { room: Room }) {
  return (
    <Flex align="center" gap={10}>
      <Avatar
        size={28}
        style={{
          backgroundColor: avatarColor(room.nick),
          fontSize: 12,
          fontWeight: 600,
          flexShrink: 0,
        }}
      >
        {room.nick.slice(0, 1) || "?"}
      </Avatar>
      <Flex vertical style={{ lineHeight: 1.3, minWidth: 0 }}>
        <Tooltip title={room.nick}>
          <Typography.Text ellipsis style={{ fontWeight: 500 }}>
            {room.nick}
          </Typography.Text>
        </Tooltip>
        <Tooltip title="在新标签页打开直播间">
          <Typography.Link
            className="mono"
            href={`https://live.bilibili.com/${room.room_id}`}
            target="_blank"
            rel="noopener noreferrer"
            style={{ fontSize: 12 }}
          >
            {room.room_id}
          </Typography.Link>
        </Tooltip>
      </Flex>
    </Flex>
  );
}

function LevelCell({ room }: { room: Room }) {
  const percent = room.next_intimacy
    ? Math.min(100, Math.round((room.intimacy / room.next_intimacy) * 100))
    : 0;
  const tip = room.next_intimacy
    ? `距下一级还需 ${(room.next_intimacy - room.intimacy).toLocaleString()} 亲密度`
    : "暂无升级进度";
  return (
    <Tooltip title={tip}>
      <Flex vertical gap={6}>
        <Typography.Text style={{ fontVariantNumeric: "tabular-nums" }}>
          Lv.{room.medal_level}
        </Typography.Text>
        <Progress percent={percent} showInfo={false} size={[56, 3]} style={{ margin: 0 }} />
      </Flex>
    </Tooltip>
  );
}

function FeedCell({ room }: { room: Room }) {
  const { token } = theme.useToken();
  const percent = Math.min(100, (room.today_feed / DAILY_FEED_MAX) * 100);
  const full = room.today_feed >= DAILY_FEED_MAX;
  // 储值只在有存储或已储满时展示，大多数牌子从未熄灭过
  const storage = room.reach_free_limit
    ? "，储值已满"
    : room.free_intimacy > 0
      ? `，已存储亲密度 ${room.free_intimacy}`
      : "";
  const tip = `今日亲密度 ${room.today_feed}/${DAILY_FEED_MAX}${storage}`;
  return (
    <Tooltip title={tip}>
      <Flex align="center" gap={8}>
        <Progress
          percent={percent}
          showInfo={false}
          size="small"
          strokeColor={full ? token.colorSuccess : undefined}
          style={{ flex: 1, minWidth: 48, margin: 0 }}
        />
        <Flex
          align="center"
          gap={2}
          style={{
            fontSize: 12,
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            color: full ? token.colorSuccess : undefined,
          }}
        >
          {full && <Icon name="check" size={12} />}
          <span>
            {room.today_feed}/{DAILY_FEED_MAX}
          </span>
        </Flex>
      </Flex>
    </Tooltip>
  );
}

// 开播状态与任务状态合并在一列，待做不显示标签，点击开播状态可跳转直播间
function StatusCell({ room, settings }: { room: Room; settings: Settings | null }) {
  const { token } = theme.useToken();
  const live = room.live_status === 1;
  const st = roomStatus(room, settings);
  return (
    <Flex align="center" gap={8}>
      <Tooltip title="打开直播间">
        <Typography.Link
          href={`https://live.bilibili.com/${room.room_id}`}
          target="_blank"
          rel="noopener noreferrer"
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 8,
            color: live ? token.colorSuccess : token.colorTextSecondary,
          }}
        >
          <Badge
            status={live ? "processing" : "default"}
            color={live ? token.colorSuccess : undefined}
          />
          {live ? "直播中" : "未开播"}
        </Typography.Link>
      </Tooltip>
      {st !== "pending" && (
        <Tooltip title={STATUS_META[st].tip}>
          <Tag color={STATUS_META[st].color} style={{ marginInlineEnd: 0 }}>
            {STATUS_META[st].label}
          </Tag>
        </Tooltip>
      )}
    </Flex>
  );
}

// 牌子点亮状态单独成列：点亮与半灰照常做任务，全灰跳过所有任务，储值情况放在提示里
function MedalCell({ room }: { room: Room }) {
  const lighting = medalLighting(room);
  const color =
    lighting === "点亮" ? "success" : lighting === "半灰" ? "warning" : "default";
  const tip =
    lighting === "全灰"
      ? "牌子已全灰（未点亮），跳过所有任务"
      : lighting === "半灰"
        ? "牌子半灰，任务照常执行"
        : "牌子正常点亮";
  const storage = room.reach_free_limit
    ? "储值已满"
    : room.free_intimacy > 0
      ? `已存储亲密度 ${room.free_intimacy}`
      : "";
  return (
    <Tooltip title={[tip, storage].filter(Boolean).join("，")}>
      <Flex align="center" gap={4}>
        <Tag color={color} style={{ marginInlineEnd: 0 }}>
          {lighting}
        </Tag>
        {room.reach_free_limit && <Tag style={{ marginInlineEnd: 0 }}>储满</Tag>}
      </Flex>
    </Tooltip>
  );
}

function ActionCell({
  row,
  settings,
  running,
  onRun,
  onRefresh,
  onWatchOrder,
}: {
  row: TaskRow;
  settings: Settings | null;
  running: string | null;
  onRun: (row: TaskRow, task: string) => void;
  onRefresh: (row: TaskRow) => void;
  onWatchOrder: (row: TaskRow) => void;
}) {
  const runnableCount = runnableTasks(row, settings).length;
  const orderPosition = (settings?.watch_order_rooms ?? []).indexOf(row.room_id);
  const taskItems: MenuProps["items"] = TASK_TYPES.map((type) => {
    const progress = row.tasks[type];
    const runnable = canRunTask(row, type, settings);
    return {
      key: TASK_PARAM[type],
      icon: <Icon name={TASK_ICON[type]} />,
      label: TASK_LABELS[type],
      extra: runnable ? `${progress?.got}/${progress?.limit}` : taskHint(row, type, settings),
    };
  });
  const items: MenuProps["items"] = [
    {
      key: "all",
      icon: <Icon name="play" />,
      label: "全部执行",
      extra: `${runnableCount} 项可执行`,
    },
    { type: "divider" },
    ...taskItems,
  ];
  // 执行入口不按任务面板与开播状态门禁，两者由后端在执行前按需拉取
  return (
    <Flex align="center" gap={8}>
      <Tooltip title="刷新状态">
        <Button
          size="small"
          icon={<Icon name="reload" size={12} />}
          loading={running === `${row.key}-refresh`}
          onClick={() => onRefresh(row)}
        />
      </Tooltip>
      <Tooltip title={orderPosition >= 0 ? `已在观看列表（第 ${orderPosition + 1} 个）` : "加入观看列表"}>
        <Button
          size="small"
          icon={<Icon name="listPlus" size={12} />}
          disabled={orderPosition >= 0}
          loading={running === `${row.key}-watch-order`}
          onClick={() => onWatchOrder(row)}
        />
      </Tooltip>
      <Dropdown
        menu={{ items, onClick: ({ key }) => onRun(row, key) }}
        trigger={["click"]}
      >
        <Tooltip title="执行任务">
          <Button
            size="small"
            icon={<Icon name="down" size={12} />}
            iconPosition="end"
          >
            执行
          </Button>
        </Tooltip>
      </Dropdown>
    </Flex>
  );
}

export default function TasksPage() {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [error, setError] = useState("");
  const [running, setRunning] = useState<string | null>(null);
  const [activeAccount, setActiveAccount] = useState(ALL_ACCOUNTS);
  const [statusFilter, setStatusFilter] = useState("all");
  const [liveFilter, setLiveFilter] = useState("all");
  const [keyword, setKeyword] = useState("");
  const [selectedKeys, setSelectedKeys] = useState<Key[]>([]);

  const load = useCallback(async () => {
    try {
      const [medalsData, settingsData] = await Promise.all([
        api<AccountMedals[]>("/api/medals"),
        api<Settings>("/api/settings"),
      ]);
      setMedals(medalsData);
      setSettings(settingsData);
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  // 实时通道可用时只靠 state 与 snapshot 事件触发重拉，不再定时轮询
  const realtime = useRealtime((event) => {
    if (event.type === "snapshot" || event.type === "state") void load();
  });

  useEffect(() => {
    void load();
  }, [load]);

  // 实时通道断开或不可用期间退回定时轮询
  useEffect(() => {
    if (realtime) return;
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [realtime, load]);

  const trigger = async (payload: RunPayload, key: string, label: string) => {
    setRunning(key);
    try {
      await api("/api/tasks/run", { method: "POST", body: JSON.stringify(payload) });
      message.success(`已触发 ${label}`);
      await load();
    } catch (e) {
      message.error(`触发失败：${e}`);
    } finally {
      setRunning(null);
    }
  };

  const refresh = async () => {
    setRunning("refresh");
    try {
      const scope = scoped ? { room_ids: selectedRoomIds } : {};
      await api("/api/rooms/refresh", { method: "POST", body: JSON.stringify(scope) });
      await load();
      message.success(scoped ? `已刷新选中的 ${selectedRoomIds.length} 个直播间` : "数据已刷新");
    } catch (e) {
      message.error(`刷新失败：${e}`);
    } finally {
      setRunning(null);
    }
  };

  // 操作列单行执行携带 manual，不按开播状态路由；顶部触发不带，仍走自动逻辑
  const runRowTask = (row: TaskRow, task: string) =>
    trigger(
      { task, account: row.account, room_ids: [row.room_id], manual: true },
      `${row.key}-${task}`,
      `${row.nick} 的${RUN_LABELS[task] ?? "待做任务"}`
    );

  // 单行刷新只更新该房间的开播状态、亲密度与任务面板，不触发任务执行
  const refreshRow = async (row: TaskRow) => {
    const key = `${row.key}-refresh`;
    setRunning(key);
    try {
      await api("/api/rooms/refresh", {
        method: "POST",
        body: JSON.stringify({ account: row.account, room_ids: [row.room_id] }),
      });
      message.success(`已刷新「${row.nick}」的任务状态`);
      await load();
    } catch (e) {
      message.error(`刷新失败：${e}`);
    } finally {
      setRunning(null);
    }
  };

  // 追加到全局观看顺序末尾，列表在设置页可调整顺序与开始时间
  const addToWatchOrder = async (row: TaskRow) => {
    setRunning(`${row.key}-watch-order`);
    try {
      const rooms = settings?.watch_order_rooms ?? [];
      const noStart = !settings?.watch_order_start;
      await api("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ watch_order_rooms: [...rooms, row.room_id] }),
      });
      message.success(
        `已把「${row.nick}」加入观看列表，排在第 ${rooms.length + 1} 个${noStart ? "；尚未设置开始时间，到设置页配置后生效" : ""}`,
      );
      await load();
    } catch (e) {
      message.error(`加入观看列表失败：${e}`);
    } finally {
      setRunning(null);
    }
  };

  const scopedRows = useMemo<TaskRow[]>(() => {
    return medals
      .filter((item) => activeAccount === ALL_ACCOUNTS || item.account === activeAccount)
      .flatMap((item) =>
        item.rooms.map((room) => ({ ...room, account: item.account, key: `${item.account}-${room.room_id}` }))
      );
  }, [medals, activeAccount]);

  // 勾选行后顶部刷新与执行的作用对象收窄为选中的直播间，未勾选时按当前标签页的账号范围
  const selectedRoomIds = useMemo(
    () => scopedRows.filter((row) => selectedKeys.includes(row.key)).map((row) => row.room_id),
    [scopedRows, selectedKeys]
  );
  const scoped = selectedRoomIds.length > 0;
  const scopedAccount = activeAccount === ALL_ACCOUNTS ? undefined : activeAccount;
  const scopeName = scoped
    ? `选中的 ${selectedRoomIds.length} 个直播间`
    : activeAccount === ALL_ACCOUNTS
      ? "全部账号"
      : `「${activeAccount}」`;
  const triggerTask = (task: string) =>
    trigger(
      scoped ? { task, room_ids: selectedRoomIds } : { task, account: scopedAccount },
      task,
      `${scopeName}的${RUN_LABELS[task]}`
    );

  const counts = useMemo(() => {
    const result = { all: scopedRows.length, pending: 0, done: 0, skipped: 0, live: 0, off: 0 };
    for (const row of scopedRows) {
      result[roomStatus(row, settings)] += 1;
      if (row.live_status === 1) result.live += 1;
      else result.off += 1;
    }
    return result;
  }, [scopedRows, settings]);

  const pendingByAccount = useMemo(() => {
    return Object.fromEntries(
      medals.map((item) => [
        item.account,
        item.rooms.filter((room) => roomStatus(room, settings) === "pending").length,
      ])
    );
  }, [medals, settings]);

  const rows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return scopedRows.filter((row) => {
      if (statusFilter !== "all" && roomStatus(row, settings) !== statusFilter) return false;
      if (liveFilter === "live" && row.live_status !== 1) return false;
      if (liveFilter === "off" && row.live_status === 1) return false;
      if (kw && !row.nick.toLowerCase().includes(kw) && !String(row.room_id).includes(kw)) {
        return false;
      }
      return true;
    });
  }, [scopedRows, statusFilter, liveFilter, keyword, settings]);

  const accountColumns: ColumnsType<TaskRow> = [
    { title: "账号", dataIndex: "account", width: 110 },
  ];

  const columns: ColumnsType<TaskRow> = [
    ...(activeAccount === ALL_ACCOUNTS ? accountColumns : []),
    { title: "主播", key: "anchor", width: 220, render: (_, row) => <AnchorCell room={row} /> },
    { title: "等级", key: "level", width: 88, render: (_, row) => <LevelCell room={row} /> },
    { title: "牌子状态", key: "medal", width: 112, render: (_, row) => <MedalCell room={row} /> },
    { title: "状态", key: "status", width: 130, render: (_, row) => <StatusCell room={row} settings={settings} /> },
    { title: "今日亲密度", key: "feed", width: 144, render: (_, row) => <FeedCell room={row} /> },
    ...TASK_TYPES.map((type) => ({
      title: (
        <Flex align="center" gap={6} style={{ color: token.colorTextSecondary }}>
          <Icon name={TASK_ICON[type]} />
          {TASK_LABELS[type]}
        </Flex>
      ),
      key: type,
      width: 96,
      render: (_: unknown, row: TaskRow) => <TaskCell room={row} type={type} settings={settings} />,
    })),
    {
      title: "操作",
      key: "action",
      width: 170,
      render: (_, row) => (
        <ActionCell
          row={row}
          settings={settings}
          running={running}
          onRun={runRowTask}
          onRefresh={refreshRow}
          onWatchOrder={addToWatchOrder}
        />
      ),
    },
  ];

  const countLabel = (label: string, count: number) => (
    <>
      {label}
      <Typography.Text type="secondary" style={{ fontSize: 12, marginInlineStart: 6 }}>
        {count}
      </Typography.Text>
    </>
  );

  // 标签页的待做数以次要文字跟在账号名后且为 0 时不显示，红色角标在切换账号时过于醒目
  const pendingLabel = (label: string, pending: number) => (pending > 0 ? countLabel(label, pending) : label);

  const tabs = [
    { key: ALL_ACCOUNTS, label: pendingLabel("全部账号", counts.pending) },
    ...medals.map((item) => ({
      key: item.account,
      label: pendingLabel(item.account, pendingByAccount[item.account] ?? 0),
    })),
  ];

  const triggerItems: MenuProps["items"] = [
    { key: "danmaku", icon: <Icon name="msg" />, label: "仅弹幕" },
    { key: "like", icon: <Icon name="like" />, label: "仅点赞" },
    { key: "watch", icon: <Icon name="eye" />, label: "仅观看" },
  ];

  return (
    <Flex vertical gap={16}>
      <Flex justify="flex-end" align="center" wrap="wrap" gap={12}>
        {scoped && (
          <Flex align="center" gap={4}>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              作用于已选的 {selectedRoomIds.length} 个直播间
            </Typography.Text>
            <Button type="link" size="small" onClick={() => setSelectedKeys([])}>
              清除选择
            </Button>
          </Flex>
        )}
        <Flex align="center" gap={8} wrap="wrap">
          <Tooltip
            title={
              scoped ? "拉取选中直播间的最新开播状态与任务面板" : "拉取最新开播状态与任务面板，逐房间请求约需数秒"
            }
          >
            <Button icon={<Icon name="reload" />} loading={running === "refresh"} onClick={refresh}>
              刷新数据
            </Button>
          </Tooltip>
          <Dropdown
            menu={{ items: triggerItems, onClick: ({ key }) => triggerTask(key) }}
            trigger={["click"]}
          >
            <Tooltip title={`对${scopeName}执行所选任务`}>
              <Button icon={<Icon name="down" size={12} />} iconPosition="end">
                执行
              </Button>
            </Tooltip>
          </Dropdown>
          <Tooltip title={`对${scopeName}执行全部任务`}>
            <Button
              type="primary"
              icon={<Icon name="play" />}
              loading={running === "all"}
              onClick={() => triggerTask("all")}
            >
              立即执行一轮
            </Button>
          </Tooltip>
        </Flex>
      </Flex>

      {error && <Alert type="error" showIcon message={`连接后端失败：${error}`} />}

      <Card
        title={<CardTitle icon={<CarryOutOutlined />}>任务面板</CardTitle>}
        styles={{ header: CARD_STYLES.header, body: { padding: "16px 20px 20px" } }}
      >
        <Tabs
          activeKey={activeAccount}
          onChange={(key) => {
            setActiveAccount(key);
            setSelectedKeys([]);
          }}
          items={tabs}
          tabBarExtraContent={
            <Flex align="center" gap={8} wrap="wrap">
              <Segmented
                value={statusFilter}
                onChange={(value) => setStatusFilter(value as string)}
                options={[
                  { value: "all", label: countLabel("全部", counts.all), tooltip: "显示全部直播间" },
                  {
                    value: "pending",
                    label: countLabel("待做", counts.pending),
                    tooltip: "只看待做的直播间",
                  },
                  {
                    value: "done",
                    label: countLabel("已完成", counts.done),
                    tooltip: "只看已完成的直播间",
                  },
                  {
                    value: "skipped",
                    label: countLabel("已跳过", counts.skipped),
                    tooltip: "只看已跳过的直播间",
                  },
                ]}
              />
              <Segmented
                value={liveFilter}
                onChange={(value) => setLiveFilter(value as string)}
                options={[
                  { value: "all", label: countLabel("全部", counts.all), tooltip: "显示全部直播间" },
                  {
                    value: "live",
                    label: countLabel("直播中", counts.live),
                    tooltip: "只看正在开播的直播间",
                  },
                  {
                    value: "off",
                    label: countLabel("未开播", counts.off),
                    tooltip: "只看未开播的直播间",
                  },
                ]}
              />
              <Tooltip title="支持主播昵称或房间号">
                <Input
                  value={keyword}
                  onChange={(event) => setKeyword(event.target.value)}
                  placeholder="搜索主播或房间号"
                  allowClear
                  prefix={<Icon name="search" />}
                  style={{ width: 220 }}
                />
              </Tooltip>
            </Flex>
          }
        />

        <Table<TaskRow>
          rowKey="key"
          size="small"
          columns={columns}
          dataSource={rows}
          scroll={{ x: 1040 }}
          rowSelection={{ selectedRowKeys: selectedKeys, onChange: setSelectedKeys, columnWidth: 32 }}
          pagination={{
            defaultPageSize: 10,
            showSizeChanger: true,
            pageSizeOptions: [10, 20, 50, 100],
            showTotal: (total) => `共 ${total} 个直播间`,
          }}
          locale={{
            emptyText: (
              <Empty
                image={Empty.PRESENTED_IMAGE_SIMPLE}
                description="没有符合当前筛选条件的直播间"
              />
            ),
          }}
        />
      </Card>
    </Flex>
  );
}
