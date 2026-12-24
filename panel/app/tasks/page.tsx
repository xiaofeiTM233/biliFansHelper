"use client";

import { api } from "@/lib/api";
import {
  AccountMedals,
  DAILY_FEED_MAX,
  Room,
  RoomStatus,
  Settings,
  TASK_LABELS,
  TASK_TYPES,
  avatarColor,
  roomStatus,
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
import type { ColumnsType } from "antd/es/table";
import type { MenuProps } from "antd";
import { useCallback, useEffect, useMemo, useState, type Key, type ReactNode } from "react";

const ALL_ACCOUNTS = "all";

const STATUS_META: Record<RoomStatus, { color: string; label: string; tip: string }> = {
  pending: { color: "processing", label: "待做", tip: "仍有任务未完成，等待执行" },
  done: { color: "success", label: "已完成", tip: "今日任务已全部完成" },
  skipped: { color: "default", label: "已跳过", tip: "今日亲密度已达阈值，跳过后续任务" },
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

type RunPayload = { task: string; account?: string; room_id?: number };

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

function runnableTasks(room: Room, settings: Settings | null): string[] {
  return TASK_TYPES.filter((type) => canRunTask(room, type, settings));
}

// 任务列只显示进度圈，不可执行的原因放在悬浮提示与下拉菜单里
function taskHint(room: Room, type: string, settings: Settings | null): string {
  const progress = room.tasks[type];
  if (!progress) return "未启用";
  if (progress.done) return "已完成";
  if (canRunTask(room, type, settings)) return "可执行";
  if (roomStatus(room, settings) !== "pending") return "该直播间已不执行任务";
  if (type === "sendDanmu") {
    return (settings?.danmaku_count ?? 1) === 0 ? "弹幕已关闭" : "直播中暂停";
  }
  if (type === "like") return settings?.like_cd === -1 ? "点赞已关闭" : "待开播";
  return settings?.watchinglive === false ? "观看已关闭" : "待开播";
}

function TaskCell({ room, type, settings }: { room: Room; type: string; settings: Settings | null }) {
  const { token } = theme.useToken();
  const progress = room.tasks[type];
  if (!progress) return <Typography.Text type="secondary">—</Typography.Text>;
  const percent = progress.limit ? Math.min(100, (progress.got / progress.limit) * 100) : 0;
  const done = progress.done;
  const blocked = !done && !canRunTask(room, type, settings);
  const color = done
    ? token.colorSuccess
    : blocked
      ? token.colorTextQuaternary
      : token.colorPrimary;
  return (
    <Tooltip
      title={`${TASK_LABELS[type]} ${progress.got}/${progress.limit} · ${taskHint(room, type, settings)}`}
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
            color: done ? token.colorSuccess : blocked ? token.colorTextTertiary : undefined,
          }}
        >
          {progress.got}/{progress.limit}
        </Typography.Text>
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
  const tip = `今日亲密度 ${room.today_feed}/${DAILY_FEED_MAX}${
    room.reach_free_limit ? "，已达今日免费上限" : ""
  }`;
  return (
    <Tooltip title={tip}>
      <Flex align="center" gap={8}>
        <Progress
          percent={percent}
          showInfo={false}
          size="small"
          strokeColor={room.reach_free_limit ? token.colorSuccess : undefined}
          style={{ flex: 1, minWidth: 48, margin: 0 }}
        />
        <Flex
          align="center"
          gap={2}
          style={{
            fontSize: 12,
            fontVariantNumeric: "tabular-nums",
            whiteSpace: "nowrap",
            color: room.reach_free_limit ? token.colorSuccess : undefined,
          }}
        >
          {room.reach_free_limit && <Icon name="check" size={12} />}
          <span>
            {room.today_feed}/{DAILY_FEED_MAX}
          </span>
        </Flex>
      </Flex>
    </Tooltip>
  );
}

// 开播状态与任务状态合并在一列，点击开播状态可跳转直播间
function StatusCell({ room, settings }: { room: Room; settings: Settings | null }) {
  const { token } = theme.useToken();
  const live = room.live_status === 1;
  const st = roomStatus(room, settings);
  const tip =
    st === "done" && room.reach_free_limit ? "已达今日免费亲密度上限" : STATUS_META[st].tip;
  return (
    <Flex align="center" gap={8}>
      <Tooltip title={`${live ? "正在直播" : "当前未开播"}，点击在新标签页打开直播间`}>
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
      <Tooltip title={tip}>
        <Tag color={STATUS_META[st].color} style={{ marginInlineEnd: 0 }}>
          {STATUS_META[st].label}
        </Tag>
      </Tooltip>
    </Flex>
  );
}

function ActionCell({
  row,
  settings,
  running,
  onRun,
  onRefresh,
}: {
  row: TaskRow;
  settings: Settings | null;
  running: string | null;
  onRun: (row: TaskRow, task: string) => void;
  onRefresh: (row: TaskRow) => void;
}) {
  const runnable = runnableTasks(row, settings);
  const noRunnable = runnable.length === 0;
  const taskItems: MenuProps["items"] = TASK_TYPES.map((type) => {
    const progress = row.tasks[type];
    const enabled = canRunTask(row, type, settings);
    return {
      key: TASK_PARAM[type],
      icon: <Icon name={TASK_ICON[type]} />,
      label: TASK_LABELS[type],
      extra: enabled ? `${progress?.got}/${progress?.limit}` : taskHint(row, type, settings),
      disabled: !enabled,
    };
  });
  const items: MenuProps["items"] = [
    {
      key: "all",
      icon: <Icon name="play" />,
      label: "全部执行",
      extra: noRunnable ? "当前没有可执行的任务" : `${runnable.length} 项可执行`,
      disabled: noRunnable,
    },
    { type: "divider" },
    ...taskItems,
  ];
  return (
    <Flex align="center" gap={8}>
      <Tooltip title="刷新该直播间的任务状态">
        <Button
          size="small"
          icon={<Icon name="reload" size={12} />}
          loading={running === `${row.key}-refresh`}
          onClick={() => onRefresh(row)}
        />
      </Tooltip>
      {roomStatus(row, settings) === "pending" && (
        <Dropdown
          menu={{ items, onClick: ({ key }) => onRun(row, key) }}
          trigger={["click"]}
          disabled={noRunnable}
        >
          <Tooltip title={noRunnable ? "当前没有可执行的任务" : "选择要执行的任务"}>
            <Button
              size="small"
              disabled={noRunnable}
              icon={<Icon name="down" size={12} />}
              iconPosition="end"
            >
              执行
            </Button>
          </Tooltip>
        </Dropdown>
      )}
    </Flex>
  );
}

export default function TasksPage() {
  const { message } = App.useApp();
  const { token } = theme.useToken();
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [syncedAt, setSyncedAt] = useState("");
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
    await load();
    setRunning(null);
    message.success("数据已刷新");
  };

  const scopedAccount = activeAccount === ALL_ACCOUNTS ? undefined : activeAccount;
  const scopeName = activeAccount === ALL_ACCOUNTS ? "全部账号" : `「${activeAccount}」`;
  const triggerTask = (task: string) =>
    trigger({ task, account: scopedAccount }, task, `${scopeName}的${RUN_LABELS[task]}`);

  const runRowTask = (row: TaskRow, task: string) =>
    trigger(
      { task, account: row.account, room_id: row.room_id },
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
        body: JSON.stringify({ account: row.account, room_id: row.room_id }),
      });
      message.success(`已刷新「${row.nick}」的任务状态`);
      await load();
    } catch (e) {
      message.error(`刷新失败：${e}`);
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
      width: 140,
      render: (_, row) => (
        <ActionCell
          row={row}
          settings={settings}
          running={running}
          onRun={runRowTask}
          onRefresh={refreshRow}
        />
      ),
    },
  ];

  const tabs = [
    {
      key: ALL_ACCOUNTS,
      label: (
        <Flex align="center" gap={8}>
          全部账号
          <Badge count={counts.pending} />
        </Flex>
      ),
    },
    ...medals.map((item) => ({
      key: item.account,
      label: (
        <Flex align="center" gap={8}>
          {item.account}
          <Badge count={pendingByAccount[item.account] ?? 0} />
        </Flex>
      ),
    })),
  ];

  const countLabel = (label: string, count: number) => (
    <>
      {label}
      <Typography.Text type="secondary" style={{ fontSize: 12, marginInlineStart: 6 }}>
        {count}
      </Typography.Text>
    </>
  );

  const triggerItems: MenuProps["items"] = [
    { key: "danmaku", icon: <Icon name="msg" />, label: "仅弹幕" },
    { key: "like", icon: <Icon name="like" />, label: "仅点赞" },
    { key: "watch", icon: <Icon name="eye" />, label: "仅观看" },
  ];

  const runBatch = async () => {
    const targets = scopedRows.filter(
      (row) => selectedKeys.includes(row.key) && runnableTasks(row, settings).length > 0
    );
    if (!targets.length) {
      message.info("所选直播间暂无可执行任务");
      return;
    }
    setRunning("batch");
    const results = await Promise.allSettled(
      targets.map((row) =>
        api("/api/tasks/run", {
          method: "POST",
          body: JSON.stringify({ task: "all", account: row.account, room_id: row.room_id }),
        })
      )
    );
    const failed = results.filter((item) => item.status === "rejected").length;
    if (failed) message.error(`已触发 ${targets.length - failed} 个直播间，${failed} 个触发失败`);
    else message.success(`已触发 ${targets.length} 个直播间的任务`);
    setSelectedKeys([]);
    setRunning(null);
    load();
  };

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" wrap="wrap" gap={12}>
        <Typography.Text type="secondary">
          以粉丝团任务完成状态为决策依据，按直播间查看今日亲密度与任务进度，可单独或批量执行。
          最近刷新 {syncedAt || "--"}
        </Typography.Text>
        <Flex align="center" gap={8} wrap="wrap">
          <Tooltip title="重新拉取页面数据">
            <Button icon={<Icon name="reload" />} loading={running === "refresh"} onClick={refresh}>
              刷新数据
            </Button>
          </Tooltip>
          <Dropdown
            menu={{ items: triggerItems, onClick: ({ key }) => triggerTask(key) }}
            trigger={["click"]}
          >
            <Tooltip title={`按任务类型对${scopeName}触发执行`}>
              <Button icon={<Icon name="down" size={12} />} iconPosition="end">
                执行
              </Button>
            </Tooltip>
          </Dropdown>
          <Tooltip title={`对${scopeName}触发一轮完整任务`}>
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

      <Card styles={{ body: { padding: 24 } }}>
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

        {selectedKeys.length > 0 && (
          <Alert
            type="info"
            showIcon
            style={{ marginBottom: 16 }}
            message={
              <>
                已选{" "}
                <Typography.Text strong style={{ color: token.colorPrimary }}>
                  {selectedKeys.length}
                </Typography.Text>{" "}
                项
              </>
            }
            action={
              <Flex align="center" gap={8}>
                <Tooltip title="执行所选直播间的全部可执行任务">
                  <Button size="small" loading={running === "batch"} onClick={runBatch}>
                    批量执行
                  </Button>
                </Tooltip>
                <Tooltip title="清除当前选择">
                  <Button size="small" type="link" onClick={() => setSelectedKeys([])}>
                    取消选择
                  </Button>
                </Tooltip>
              </Flex>
            }
          />
        )}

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
