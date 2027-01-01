"use client";

import { api } from "@/lib/api";
import type { NotifyChannel, NotifyChannelType, NotifySettings, Settings } from "@/lib/types";
import { CARD_STYLES, CardTitle } from "../card";
import { BellOutlined, PlusOutlined, SendOutlined } from "@ant-design/icons";
import {
  App,
  Button,
  Card,
  Flex,
  Form,
  Input,
  Modal,
  Popconfirm,
  Select,
  Space,
  Switch,
  Table,
  Tag,
  TimePicker,
  Typography,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import dayjs from "dayjs";
import { useState } from "react";

const DEFAULT_NOTIFY: NotifySettings = {
  enabled: false,
  on_task_complete: true,
  on_error: true,
  daily_summary_enabled: false,
  daily_summary_time: "23:50",
  channels: [],
};

const CHANNEL_META: Record<NotifyChannelType, { label: string; color: string }> = {
  qmsgv3: { label: "Qmsg v3", color: "blue" },
  serverchan: { label: "Server酱", color: "green" },
  pushplus: { label: "PushPlus", color: "cyan" },
  bark: { label: "Bark", color: "orange" },
  telegram: { label: "Telegram", color: "geekblue" },
  wecom: { label: "企业微信", color: "lime" },
  dingtalk: { label: "钉钉", color: "purple" },
  webhook: { label: "Webhook", color: "default" },
};

function maskSecret(val: unknown): string {
  const s = String(val ?? "").trim();
  if (!s) return "未填写";
  if (s.length <= 8) return "****";
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function channelSummaryLines(ch: NotifyChannel): [string, string] {
  const c = ch.config || {};
  switch (ch.type) {
    case "qmsgv3":
      return [
        `Key: ${maskSecret(c.key)}`,
        `${c.group ? `群 ${c.group}` : "私聊"} · ${c.use_markdown !== false ? "Markdown" : "纯文本"}`,
      ];
    case "serverchan":
      return [`SendKey: ${maskSecret(c.sendkey)}`, "Turbo / SC3 自动识别"];
    case "pushplus":
      return [`Token: ${maskSecret(c.token)}`, `${c.topic ? `群组 ${c.topic}` : "私聊"} · ${c.template || "markdown"}`];
    case "bark":
      return [`Key: ${maskSecret(c.key)}`, `${c.group || "BiliFansHelper"}`];
    case "telegram":
      return [`Bot: ${maskSecret(c.bot_token)}`, `ChatID: ${c.chat_id || "未填"}`];
    case "wecom":
    case "dingtalk":
      return [`Webhook: ${maskSecret(c.webhook_url)}`, "Markdown 推送"];
    case "webhook":
      return [`URL: ${maskSecret(c.url)}`, "POST JSON 模板"];
    default:
      return ["", ""];
  }
}

export function NotifyCard({
  value,
  onUpdated,
}: {
  value?: NotifySettings;
  onUpdated: (next: Settings) => void;
}) {
  const { message } = App.useApp();
  const notify: NotifySettings = { ...DEFAULT_NOTIFY, ...(value ?? {}) };
  const [saving, setSaving] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<NotifyChannel | null>(null);
  const [chType, setChType] = useState<NotifyChannelType>("qmsgv3");
  const [chForm] = Form.useForm();

  const persistNotify = async (nextNotify: NotifySettings, toast?: string) => {
    setSaving(true);
    try {
      const updated = await api<Settings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify({ notify: nextNotify }),
      });
      onUpdated(updated);
      if (toast) message.success(toast);
    } catch (e) {
      message.error(`保存推送配置失败：${e}`);
    } finally {
      setSaving(false);
    }
  };

  const openAdd = () => {
    setEditing(null);
    setChType("qmsgv3");
    chForm.resetFields();
    chForm.setFieldsValue({
      type: "qmsgv3",
      name: "",
      enabled: true,
      use_markdown: true,
      template: "markdown",
      server: "https://api.day.app",
      group_bark: "BiliFansHelper",
      api_host: "https://api.telegram.org",
      body_template: '{"title": #title#, "content": #content#}',
    });
    setModalOpen(true);
  };

  const openEdit = (ch: NotifyChannel) => {
    setEditing(ch);
    setChType(ch.type);
    const c = ch.config || {};
    chForm.resetFields();
    chForm.setFieldsValue({
      type: ch.type,
      name: ch.name,
      enabled: ch.enabled,
      key: c.key,
      group: c.group,
      use_markdown: c.use_markdown !== false,
      sendkey: c.sendkey,
      token: c.token,
      topic: c.topic,
      template: c.template || "markdown",
      server: c.server || "https://api.day.app",
      group_bark: c.group || "BiliFansHelper",
      bot_token: c.bot_token,
      chat_id: c.chat_id,
      api_host: c.api_host || "https://api.telegram.org",
      webhook_url: c.webhook_url,
      url: c.url,
      body_template: c.body_template || '{"title": #title#, "content": #content#}',
    });
    setModalOpen(true);
  };

  const saveChannel = async () => {
    const v = await chForm.validateFields();
    const type = v.type as NotifyChannelType;
    let config: Record<string, unknown> = {};
    if (type === "qmsgv3") {
      config = { key: (v.key || "").trim(), group: (v.group || "").trim(), use_markdown: !!v.use_markdown };
    } else if (type === "serverchan") {
      config = { sendkey: (v.sendkey || "").trim() };
    } else if (type === "pushplus") {
      config = { token: (v.token || "").trim(), topic: (v.topic || "").trim(), template: v.template || "markdown" };
    } else if (type === "bark") {
      config = { key: (v.key || "").trim(), server: (v.server || "https://api.day.app").trim(), group: (v.group_bark || "BiliFansHelper").trim() };
    } else if (type === "telegram") {
      config = { bot_token: (v.bot_token || "").trim(), chat_id: (v.chat_id || "").trim(), api_host: (v.api_host || "https://api.telegram.org").trim() };
    } else if (type === "wecom" || type === "dingtalk") {
      config = { webhook_url: (v.webhook_url || "").trim() };
    } else if (type === "webhook") {
      config = { url: (v.url || "").trim(), body_template: (v.body_template || "").trim() };
    }

    const nextChannel: NotifyChannel = {
      id: editing?.id || `ch_${Date.now().toString(36)}`,
      type,
      name: (v.name || "").trim() || CHANNEL_META[type].label,
      enabled: v.enabled !== false,
      config,
    };

    const nextChannels = editing
      ? notify.channels.map((item) => (item.id === editing.id ? nextChannel : item))
      : [...notify.channels, nextChannel];

    setModalOpen(false);
    await persistNotify({ ...notify, channels: nextChannels }, editing ? "已更新推送通道" : "已添加推送通道");
  };

  const testNotify = async (channelId?: string) => {
    setTestingId(channelId || "__all__");
    try {
      const res = await api<{ results: { name: string; ok: boolean; detail: string }[] }>("/api/notify/test", {
        method: "POST",
        body: JSON.stringify(channelId ? { channel_id: channelId } : {}),
      });
      const failed = res.results.filter((r) => !r.ok);
      if (failed.length === 0) {
        message.success(`测试推送成功（${res.results.length} 个通道）`);
      } else {
        message.warning(failed.map((f) => `${f.name}: ${f.detail}`).join("；"));
      }
    } catch (e) {
      message.error(`测试推送失败：${e}`);
    } finally {
      setTestingId(null);
    }
  };

  const columns: ColumnsType<NotifyChannel> = [
    {
      title: "通道与配置摘要",
      key: "type",
      render: (_, r) => {
        const [line1, line2] = channelSummaryLines(r);
        return (
          <Flex vertical gap={2} style={{ minWidth: 0 }}>
            <Space size={4} wrap>
              <Tag color={CHANNEL_META[r.type]?.color} style={{ marginInlineEnd: 0 }}>
                {CHANNEL_META[r.type]?.label || r.type}
              </Tag>
              <Typography.Text strong style={{ fontSize: 13 }}>{r.name}</Typography.Text>
            </Space>
            <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: "16px" }}>
              {line1}
            </Typography.Text>
            <Typography.Text type="secondary" style={{ fontSize: 12, lineHeight: "16px" }}>
              {line2}
            </Typography.Text>
          </Flex>
        );
      },
    },
    {
      title: "启用",
      key: "enabled",
      width: 52,
      align: "center",
      render: (_, r) => (
        <Switch
          size="small"
          checked={r.enabled}
          loading={saving}
          onChange={(checked) =>
            persistNotify({
              ...notify,
              channels: notify.channels.map((item) => (item.id === r.id ? { ...item, enabled: checked } : item)),
            })
          }
        />
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 112,
      render: (_, r) => (
        <Space size={0}>
          <Button size="small" type="link" style={{ paddingInline: 4 }} loading={testingId === r.id} onClick={() => testNotify(r.id)}>
            测试
          </Button>
          <Button size="small" type="link" style={{ paddingInline: 4 }} onClick={() => openEdit(r)}>
            编辑
          </Button>
          <Popconfirm
            title="删除推送通道"
            description={`确认删除 ${r.name}？`}
            onConfirm={() =>
              persistNotify(
                { ...notify, channels: notify.channels.filter((item) => item.id !== r.id) },
                "已删除推送通道"
              )
            }
          >
            <Button size="small" type="link" danger style={{ paddingInline: 4 }}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  const summaryTimeVal = notify.daily_summary_time ? dayjs(notify.daily_summary_time, "HH:mm") : dayjs("23:50", "HH:mm");

  return (
    <Card
      title={<CardTitle icon={<BellOutlined />}>消息推送</CardTitle>}
      extra={
        <Space size={6}>
          <Button
            size="small"
            icon={<SendOutlined />}
            loading={testingId === "__all__"}
            disabled={notify.channels.filter((c) => c.enabled).length === 0}
            onClick={() => testNotify()}
          >
            测试
          </Button>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={openAdd}>
            添加
          </Button>
        </Space>
      }
      styles={CARD_STYLES}
    >
      <Flex vertical gap={10}>
        <Flex gap={14} wrap="wrap" align="center">
          <Space size={6}>
            <Switch
              size="small"
              checked={notify.enabled}
              loading={saving}
              onChange={(checked) => persistNotify({ ...notify, enabled: checked }, checked ? "已开启消息推送" : "已关闭消息推送")}
            />
            <Typography.Text style={{ fontSize: 13 }}>全局推送</Typography.Text>
          </Space>
          <Space size={6}>
            <Switch
              size="small"
              checked={notify.on_task_complete}
              loading={saving}
              onChange={(checked) => persistNotify({ ...notify, on_task_complete: checked })}
            />
            <Typography.Text type="secondary" style={{ fontSize: 13 }}>任务完成</Typography.Text>
          </Space>
          <Space size={6}>
            <Switch
              size="small"
              checked={notify.on_error}
              loading={saving}
              onChange={(checked) => persistNotify({ ...notify, on_error: checked })}
            />
            <Typography.Text type="secondary" style={{ fontSize: 13 }}>异常告警</Typography.Text>
          </Space>
        </Flex>

        <Flex gap={10} wrap="wrap" align="center">
          <Space size={6}>
            <Switch
              size="small"
              checked={!!notify.daily_summary_enabled}
              loading={saving}
              onChange={(checked) => persistNotify({ ...notify, daily_summary_enabled: checked }, checked ? "已开启每日定时汇总推送" : "已关闭每日定时汇总推送")}
            />
            <Typography.Text style={{ fontSize: 13 }}>每日定时汇总</Typography.Text>
          </Space>
          <TimePicker
            size="small"
            format="HH:mm"
            allowClear={false}
            disabled={!notify.daily_summary_enabled}
            value={summaryTimeVal}
            onChange={(val) => {
              if (!val) return;
              persistNotify({ ...notify, daily_summary_time: val.format("HH:mm") }, `每日汇总时间已设为 ${val.format("HH:mm")}`);
            }}
            style={{ width: 92 }}
          />
        </Flex>

        <Table<NotifyChannel>
          rowKey="id"
          size="small"
          columns={columns}
          dataSource={notify.channels}
          pagination={false}
          scroll={{ x: "max-content" }}
          locale={{ emptyText: "暂未配置通道" }}
        />
      </Flex>

      <Modal
        title={editing ? "编辑推送通道" : "添加推送通道"}
        open={modalOpen}
        onCancel={() => setModalOpen(false)}
        onOk={saveChannel}
        okText="保存"
        destroyOnHidden
      >
        <Form form={chForm} layout="vertical" style={{ marginTop: 12 }}>
          <Form.Item name="type" label="通道类型" rules={[{ required: true }]}>
            <Select
              disabled={editing !== null}
              onChange={(v) => setChType(v as NotifyChannelType)}
              options={(Object.keys(CHANNEL_META) as NotifyChannelType[]).map((k) => ({
                value: k,
                label: CHANNEL_META[k].label,
              }))}
            />
          </Form.Item>
          <Form.Item name="name" label="备注名称（可选）">
            <Input placeholder={CHANNEL_META[chType].label} />
          </Form.Item>

          {chType === "qmsgv3" ? (
            <>
              <Form.Item name="key" label="Qmsg v3 Key" rules={[{ required: true, message: "请输入 Qmsg Key" }]}>
                <Input.Password placeholder="输入 Qmsg 酱 v3 Key" autoComplete="off" />
              </Form.Item>
              <Form.Item name="group" label="QQ 群号（留空则私聊推送）">
                <Input placeholder="输入 QQ 群号（选填）" />
              </Form.Item>
              <Form.Item name="use_markdown" label="Markdown 推送（仅私有托管机器人支持）" valuePropName="checked">
                <Switch />
              </Form.Item>
            </>
          ) : null}

          {chType === "serverchan" ? (
            <Form.Item name="sendkey" label="SendKey（自动兼容 Turbo 与 Server酱3）" rules={[{ required: true, message: "请输入 SendKey" }]}>
              <Input.Password placeholder="SCT... 或 sctp..." autoComplete="off" />
            </Form.Item>
          ) : null}

          {chType === "pushplus" ? (
            <>
              <Form.Item name="token" label="PushPlus Token" rules={[{ required: true, message: "请输入 Token" }]}>
                <Input.Password placeholder="输入 PushPlus Token" autoComplete="off" />
              </Form.Item>
              <Form.Item name="topic" label="群组编码（可选）">
                <Input placeholder="留空仅推送给自己" />
              </Form.Item>
              <Form.Item name="template" label="消息模板">
                <Select options={[{ value: "markdown", label: "Markdown" }, { value: "txt", label: "纯文本" }]} />
              </Form.Item>
            </>
          ) : null}

          {chType === "bark" ? (
            <>
              <Form.Item name="key" label="Bark Device Key" rules={[{ required: true, message: "请输入 Bark Key" }]}>
                <Input.Password placeholder="输入 Bark Key" autoComplete="off" />
              </Form.Item>
              <Form.Item name="server" label="Bark 服务器地址">
                <Input placeholder="https://api.day.app" />
              </Form.Item>
              <Form.Item name="group_bark" label="分组名称">
                <Input placeholder="BiliFansHelper" />
              </Form.Item>
            </>
          ) : null}

          {chType === "telegram" ? (
            <>
              <Form.Item name="bot_token" label="Bot Token" rules={[{ required: true, message: "请输入 Bot Token" }]}>
                <Input.Password placeholder="123456:ABC..." autoComplete="off" />
              </Form.Item>
              <Form.Item name="chat_id" label="Chat ID" rules={[{ required: true, message: "请输入 Chat ID" }]}>
                <Input placeholder="用户或群组 Chat ID" />
              </Form.Item>
              <Form.Item name="api_host" label="API Host（可填反代地址）">
                <Input placeholder="https://api.telegram.org" />
              </Form.Item>
            </>
          ) : null}

          {chType === "wecom" || chType === "dingtalk" ? (
            <Form.Item name="webhook_url" label="机器人 Webhook URL" rules={[{ required: true, message: "请输入 Webhook URL" }]}>
              <Input.Password placeholder="https://..." autoComplete="off" />
            </Form.Item>
          ) : null}

          {chType === "webhook" ? (
            <>
              <Form.Item name="url" label="请求 URL（POST JSON）" rules={[{ required: true, message: "请输入 URL" }]}>
                <Input placeholder="https://..." />
              </Form.Item>
              <Form.Item
                name="body_template"
                label="JSON Body 模板"
                extra="占位符 #title# 与 #content# 会自动替换为带引号的 JSON 字符串，无需外加引号"
              >
                <Input.TextArea rows={3} />
              </Form.Item>
            </>
          ) : null}
        </Form>
      </Modal>
    </Card>
  );
}
