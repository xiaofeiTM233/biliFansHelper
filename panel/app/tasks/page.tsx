"use client";

import { api } from "@/lib/api";
import {
  AccountMedals,
  AccountStatus,
  DAILY_FEED_MAX,
  Room,
  RoomStatus,
  Settings,
  TASK_LABELS,
  TASK_TYPES,
  avatarColor,
  isMaxLevel,
  roomStatus,
} from "@/lib/types";
import {
  App,
  Avatar,
  Button,
  Card,
  Flex,
  Input,
  Progress,
  Select,
  Table,
  Tag,
  Typography,
  theme,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";

const STATUS_META: Record<RoomStatus, { color: string; label: string }> = {
  pending: { color: "processing", label: "待做" },
  done: { color: "success", label: "已完成" },
  max: { color: "warning", label: "满级" },
  skipped: { color: "default", label: "已跳过" },
};

const TASK_PARAM: Record<string, string> = {
  sendDanmu: "danmaku",
  like: "like",
  watchLive: "watch",
};

function canRunTask(room: Room, type: string, settings: Settings | null): boolean {
  if (roomStatus(room, settings) !== "pending") return false;
  const progress = room.tasks[type];
  if (!progress || progress.done) return false;
  if (type === "sendDanmu") {
    return room.live_status !== 1 && (settings?.danmaku_count ?? 1) !== 0;
  }
  if (type === "like") {
    return room.live_status === 1 && settings?.like_cd !== -1;
  }
  if (type === "watchLive") {
    return room.live_status === 1 && (settings?.watchinglive ?? true);
  }
  return false;
}

function TaskCell({ room, type }: { room: Room; type: string }) {
  const { token } = theme.useToken();
  const progress = room.tasks[type];
  if (!progress) {
    return <Typography.Text type="secondary">—</Typography.Text>;
  }
  if (progress.done) {
    return (
      <span
        style={{
          color: token.colorSuccess,
          fontSize: 12.5,
          fontVariantNumeric: "tabular-nums",
          whiteSpace: "nowrap",
        }}
      >
        ✓ {progress.got}/{progress.limit}
      </span>
    );
  }
  const percent = progress.limit ? Math.min(100, (progress.got / progress.limit) * 100) : 0;
  return (
    <Flex align="center" gap={8}>
      <Progress percent={percent} showInfo={false} size="small" style={{ width: 44, margin: 0 }} />
      <Typography.Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
        {progress.got}/{progress.limit}
      </Typography.Text>
    </Flex>
  );
}

function FeedCell({ room }: { room: Room }) {
  const { token } = theme.useToken();
  const percent = Math.min(100, (room.today_feed / DAILY_FEED_MAX) * 100);
  return (
    <Flex align="center" gap={8}>
      <Progress
        percent={percent}
        showInfo={false}
        size="small"
        style={{ width: 56, margin: 0 }}
        strokeColor={room.reach_free_limit ? token.colorSuccess : undefined}
      />
      <Typography.Text type="secondary" style={{ fontSize: 12, fontVariantNumeric: "tabular-nums" }}>
        {room.today_feed}/{DAILY_FEED_MAX}
      </Typography.Text>
      {room.reach_free_limit && (
        <Tag color="success" style={{ marginInlineEnd: 0 }}>
          免费已满
        </Tag>
      )}
    </Flex>
  );
}

function AccountCard({
  account,
  status,
  settings,
  running,
  onRun,
}: {
  account: AccountMedals;
  status?: AccountStatus;
  settings: Settings | null;
  running: string | null;
  onRun: (account: string, room: Room, task: string) => void;
}) {
  const { token } = theme.useToken();
  const liveCount = account.rooms.filter((room) => room.live_status === 1).length;
  let doneCount = 0;
  let maxCount = 0;
  for (const room of account.rooms) {
    const st = roomStatus(room, settings);
    if (st === "done") doneCount += 1;
    if (st === "max") maxCount += 1;
  }

  const columns: ColumnsType<Room> = [
    {
      title: "主播",
      key: "anchor",
      width: 180,
      render: (_, room) => (
        <Flex align="center" gap={10}>
          <Avatar
            size={26}
            style={{
              backgroundColor: avatarColor(room.nick),
              fontSize: 11,
              fontWeight: 600,
              flexShrink: 0,
            }}
          >
            {room.nick.slice(0, 1) || "?"}
          </Avatar>
          <Flex vertical style={{ lineHeight: 1.35, minWidth: 0 }}>
            <Typography.Text style={{ fontSize: 13.5, fontWeight: 500 }} ellipsis>
              {room.nick}
            </Typography.Text>
            <Typography.Text
              type="secondary"
              className="mono"
              style={{ fontSize: 12 }}
            >
              {room.room_id}
            </Typography.Text>
          </Flex>
        </Flex>
      ),
    },
    {
      title: "等级",
      dataIndex: "medal_level",
      width: 75,
      render: (value: number) => (
        <Tag color={value >= 120 ? "warning" : undefined}>Lv.{value}</Tag>
      ),
    },
    {
      title: "开播",
      dataIndex: "live_status",
      width: 86,
      render: (value: number) =>
        value === 1 ? (
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              gap: 6,
              color: token.colorSuccess,
              fontSize: 13,
              whiteSpace: "nowrap",
            }}
          >
            <span
              style={{
                width: 6,
                height: 6,
                borderRadius: "50%",
                background: token.colorSuccess,
                display: "inline-block",
              }}
            />
            直播中
          </span>
        ) : (
          <Typography.Text type="secondary">未播</Typography.Text>
        ),
    },
    {
      title: "今日亲密度",
      key: "feed",
      width: 200,
      render: (_, room) => <FeedCell room={room} />,
    },
    ...TASK_TYPES.map((type) => ({
      title: TASK_LABELS[type],
      key: type,
      width: 150,
      render: (_: unknown, room: Room) => {
        const progress = room.tasks[type];
        const canRun = canRunTask(room, type, settings);
        const showButton = !!progress && !progress.done && roomStatus(room, settings) !== "max";
        const taskParam = TASK_PARAM[type];
        const key = `${account.account}-${room.room_id}-${taskParam}`;
        return (
          <Flex align="center" gap={6}>
            <TaskCell room={room} type={type} />
            {showButton && (
              <Button
                size="small"
                loading={running === key}
                disabled={!canRun}
                title={canRun ? `执行${TASK_LABELS[type]}任务` : "当前开播状态或配置不适用该任务"}
                style={{ padding: "0 6px", fontSize: 12 }}
                onClick={() => onRun(account.account, room, taskParam)}
              >
                执行
              </Button>
            )}
          </Flex>
        );
      },
    })),
    {
      title: "状态",
      key: "status",
      width: 84,
      render: (_, room) => {
        const st = roomStatus(room, settings);
        return <Tag color={STATUS_META[st].color}>{STATUS_META[st].label}</Tag>;
      },
    },
    {
      title: "操作",
      key: "action",
      width: 94,
      render: (_, room) => {
        const st = roomStatus(room, settings);
        if (st !== "pending") {
          return <Typography.Text type="secondary">—</Typography.Text>;
        }
        const key = `${account.account}-${room.room_id}-all`;
        return (
          <Button
            size="small"
            loading={running === key}
            style={{ padding: "0 6px", fontSize: 12 }}
            onClick={() => onRun(account.account, room, "all")}
          >
            全部执行
          </Button>
        );
      },
    },
  ];

  return (
    <Card
      size="small"
      title={
        <Flex align="center" gap={8}>
          <span>{account.account}</span>
          {liveCount > 0 && <Tag color="processing">{liveCount} 个直播中</Tag>}
        </Flex>
      }
      extra={
        <Typography.Text type="secondary" style={{ fontSize: 13 }}>
          {account.rooms.length} 个牌子 · 待做 {status?.pending ?? 0} · 已完成 {doneCount} · 满级{" "}
          {maxCount}
        </Typography.Text>
      }
      styles={{ body: { padding: 0 } }}
    >
      <Table<Room>
        rowKey="room_id"
        size="small"
        columns={columns}
        dataSource={account.rooms}
        pagination={false}
        scroll={{ x: 1169 }}
      />
    </Card>
  );
}

export default function TasksPage() {
  const { message } = App.useApp();
  const router = useRouter();
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [status, setStatus] = useState<AccountStatus[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [syncedAt, setSyncedAt] = useState("");
  const [error, setError] = useState("");
  const [running, setRunning] = useState<string | null>(null);
  const [accountFilter, setAccountFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [liveFilter, setLiveFilter] = useState<string>("all");
  const [keyword, setKeyword] = useState("");

  const load = useCallback(async () => {
    try {
      const [medalsData, statusData, settingsData] = await Promise.all([
        api<AccountMedals[]>("/api/medals"),
        api<AccountStatus[]>("/api/status"),
        api<Settings>("/api/settings"),
      ]);
      setMedals(medalsData);
      setStatus(statusData);
      setSettings(settingsData);
      setSyncedAt(new Date().toLocaleTimeString("zh-CN", { hour12: false }));
      setError("");
    } catch (e) {
      setError(String(e));
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 5000);
    return () => clearInterval(timer);
  }, [load]);

  const trigger = async (
    payload: { task: string; account?: string; room_id?: number },
    key: string,
    label: string
  ) => {
    setRunning(key);
    try {
      await api("/api/tasks/run", { method: "POST", body: JSON.stringify(payload) });
      message.success(`已触发 ${label}`);
      load();
    } catch (e) {
      message.error(`触发失败：${e}`);
    } finally {
      setRunning(null);
    }
  };

  const scopedAccount = accountFilter === "all" ? undefined : accountFilter;

  const triggerTask = (task: string, label: string) => {
    trigger({ task, account: scopedAccount }, task, label);
  };

  const runTask = (account: string, room: Room, task: string) => {
    const key = `${account}-${room.room_id}-${task}`;
    const labels: Record<string, string> = {
      all: "待做任务",
      danmaku: "弹幕任务",
      like: "点赞任务",
      watch: "观看任务",
    };
    trigger(
      { task, account, room_id: room.room_id },
      key,
      `${room.nick} 的${labels[task] ?? "待做任务"}`
    );
  };

  const accounts = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return medals
      .filter((item) => accountFilter === "all" || item.account === accountFilter)
      .map((item) => ({
        ...item,
        rooms: item.rooms.filter((room) => {
          if (settings && statusFilter !== "all" && roomStatus(room, settings) !== statusFilter) {
            return false;
          }
          if (liveFilter === "live" && room.live_status !== 1) return false;
          if (liveFilter === "offline" && room.live_status === 1) return false;
          if (
            kw &&
            !room.nick.toLowerCase().includes(kw) &&
            !String(room.room_id).includes(kw)
          ) {
            return false;
          }
          return true;
        }),
      }))
      .filter((item) => item.rooms.length > 0);
  }, [medals, accountFilter, statusFilter, liveFilter, keyword, settings]);

  const totalRooms = medals.reduce((sum, item) => sum + item.rooms.length, 0);
  const totalPending = status.reduce((sum, item) => sum + item.pending, 0);
  const totalLive = status.reduce((sum, item) => sum + item.live, 0);

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Flex align="center" gap={8} wrap="wrap">
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            共 {totalRooms} 个牌子
          </Typography.Text>
          <span className="sep" />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            待做 {totalPending}
          </Typography.Text>
          <span className="sep" />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            直播中 {totalLive}
          </Typography.Text>
          <span className="sep" />
          <Typography.Text type="secondary" style={{ fontSize: 13 }}>
            最近刷新 {syncedAt || "--"}
          </Typography.Text>
        </Flex>
        <Flex align="center" gap={8} wrap="wrap">
          <Button
            size="small"
            loading={running === "danmaku"}
            onClick={() => triggerTask("danmaku", "弹幕任务")}
          >
            仅弹幕
          </Button>
          <Button
            size="small"
            loading={running === "like"}
            onClick={() => triggerTask("like", "点赞任务")}
          >
            仅点赞
          </Button>
          <Button
            size="small"
            loading={running === "watch"}
            onClick={() => triggerTask("watch", "观看任务")}
          >
            仅观看
          </Button>
          <Button
            type="primary"
            loading={running === "all"}
            onClick={() => triggerTask("all", "一轮任务")}
          >
            立即执行一轮
          </Button>
        </Flex>
      </Flex>

      {error && (
        <Card size="small" styles={{ body: { padding: "12px 16px" } }}>
          <Typography.Text type="danger">连接后端失败：{error}</Typography.Text>
        </Card>
      )}

      <Flex align="center" gap={8} wrap="wrap">
        <Select
          value={accountFilter}
          onChange={setAccountFilter}
          style={{ width: 150 }}
          options={[
            { value: "all", label: "全部账号" },
            ...medals.map((item) => ({ value: item.account, label: item.account })),
          ]}
        />
        <Select
          value={statusFilter}
          onChange={setStatusFilter}
          style={{ width: 140 }}
          options={[
            { value: "all", label: "全部状态" },
            { value: "pending", label: "待做" },
            { value: "done", label: "已完成" },
            { value: "max", label: "满级" },
            { value: "skipped", label: "已跳过" },
          ]}
        />
        <Select
          value={liveFilter}
          onChange={setLiveFilter}
          style={{ width: 150 }}
          options={[
            { value: "all", label: "全部开播状态" },
            { value: "live", label: "直播中" },
            { value: "offline", label: "未播" },
          ]}
        />
        <Input
          allowClear
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索主播 / 房间号…"
          style={{ width: 210 }}
        />
        <Typography.Text type="secondary" style={{ marginLeft: "auto", fontSize: 12 }}>
          自动刷新 5s
        </Typography.Text>
      </Flex>

      {!error && medals.length === 0 && (
        <Card size="small" styles={{ body: { padding: "12px 16px" } }}>
          <Flex align="center" gap={12} wrap="wrap">
            <Typography.Text type="secondary">还没有账号，先到设置页添加账号。</Typography.Text>
            <Button size="small" onClick={() => router.push("/settings")}>
              前往设置
            </Button>
          </Flex>
        </Card>
      )}

      {medals.length > 0 && accounts.length === 0 && (
        <Typography.Text type="secondary">没有匹配筛选条件的房间</Typography.Text>
      )}

      {accounts.map((account) => (
        <AccountCard
          key={account.account}
          account={account}
          status={status.find((item) => item.account === account.account)}
          settings={settings}
          running={running}
          onRun={runTask}
        />
      ))}
    </Flex>
  );
}
