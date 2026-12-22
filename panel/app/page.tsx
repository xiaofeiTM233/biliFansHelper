"use client";

import { api } from "@/lib/api";
import {
  App,
  Button,
  Card,
  Col,
  Flex,
  Row,
  Space,
  Statistic,
  Table,
  Tag,
  Typography,
} from "antd";
import { useCallback, useEffect, useState } from "react";
import type { ColumnsType } from "antd/es/table";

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
  if (!progress) return <span>-</span>;
  if (progress.done) return <Tag color="success">已满</Tag>;
  return (
    <Typography.Text type="secondary">
      {progress.got}/{progress.limit}
    </Typography.Text>
  );
}

function roomColumns(): ColumnsType<Room> {
  return [
    {
      title: "主播",
      dataIndex: "nick",
      width: 140,
      ellipsis: true,
    },
    {
      title: "房间",
      dataIndex: "room_id",
      width: 90,
      render: (value: number) => (
        <Typography.Text type="secondary">{value}</Typography.Text>
      ),
    },
    {
      title: "牌子等级",
      dataIndex: "medal_level",
      width: 100,
      render: (value: number) => <Tag>Lv.{value}</Tag>,
    },
    {
      title: "今日亲密度",
      dataIndex: "today_feed",
      width: 140,
      render: (_: number, room: Room) =>
        room.reach_free_limit ? (
          <Space size={4}>
            {room.today_feed}
            <Tag color="success">免费已满</Tag>
          </Space>
        ) : (
          room.today_feed
        ),
    },
    {
      title: "亲密度",
      width: 150,
      render: (_: unknown, room: Room) => (
        <Typography.Text type="secondary">
          {room.intimacy}/{room.next_intimacy}
        </Typography.Text>
      ),
    },
    {
      title: "开播",
      dataIndex: "live_status",
      width: 90,
      render: (value: number) =>
        value === 1 ? <Tag color="processing">直播中</Tag> : <Tag>未播</Tag>,
    },
    ...Object.entries(TASK_LABELS).map(([key, label]) => ({
      title: label,
      key: key,
      width: 80,
      render: (_: unknown, room: Room) => <TaskCell room={room} type={key} />,
    })),
  ];
}

function StatusCards({ status }: { status: AccountStatus }) {
  return (
    <Row gutter={[12, 12]}>
      <Col xs={8} md={4}>
        <Statistic title="粉丝牌" value={status.rooms} />
      </Col>
      <Col xs={8} md={5}>
        <Statistic title="待做房间" value={status.pending} />
      </Col>
      <Col xs={8} md={5}>
        <Statistic title="待弹幕" value={status.pending_danmaku} />
      </Col>
      <Col xs={8} md={5}>
        <Statistic title="待点赞" value={status.pending_like} />
      </Col>
      <Col xs={8} md={5}>
        <Statistic title="待观看" value={status.pending_watch} />
      </Col>
    </Row>
  );
}

export default function Home() {
  const { message } = App.useApp();
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [status, setStatus] = useState<AccountStatus[]>([]);
  const [error, setError] = useState("");
  const [triggering, setTriggering] = useState(false);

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
    setTriggering(true);
    try {
      await api("/api/tasks/run", { method: "POST" });
      message.success("已触发一轮任务");
      refresh();
    } catch (e) {
      message.error(`触发失败: ${e}`);
    } finally {
      setTriggering(false);
    }
  };

  return (
    <Flex vertical gap={16}>
      <Space style={{ width: "100%", justifyContent: "space-between" }}>
        <Typography.Title level={4} style={{ margin: 0 }}>
          任务面板
        </Typography.Title>
        <Space>
          <Typography.Text type="secondary">每 5 秒自动刷新</Typography.Text>
          <Button type="primary" loading={triggering} onClick={triggerRound}>
            立即执行一轮
          </Button>
        </Space>
      </Space>

      {error && (
        <Card size="small">
          <Typography.Text type="danger">连接后端失败：{error}</Typography.Text>
        </Card>
      )}

      {medals.map((account) => (
        <Card key={account.account} title={account.account}>
          {(() => {
            const stat = status.find((item) => item.account === account.account);
            return stat ? <StatusCards status={stat} /> : null;
          })()}
          <Table
            style={{ marginTop: 16 }}
            size="small"
            rowKey="room_id"
            columns={roomColumns()}
            dataSource={account.rooms}
            pagination={{ pageSize: 20, showSizeChanger: false, hideOnSinglePage: true }}
          />
        </Card>
      ))}
    </Flex>
  );
}
