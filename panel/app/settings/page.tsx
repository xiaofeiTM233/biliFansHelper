// panel/app/settings/page.tsx
"use client";

import { api } from "@/lib/api";
import type { Account, Settings, TaskMode } from "@/lib/types";
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Col,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Select,
  Space,
  Switch,
  Table,
  Typography,
} from "antd";
import { useCallback, useEffect, useState } from "react";
import type { ColumnsType } from "antd/es/table";

type ListField = "whitelist" | "blacklist" | "danmaku_times" | "like_times" | "watch_times";

type FormValues = Omit<Settings, ListField> & Record<`${ListField}_text`, string>;

type OverrideField = { name: keyof Settings; label: string; min: number };

const TASK_MODE_OPTIONS: { value: TaskMode; label: string }[] = [
  { value: "manual", label: "手动" },
  { value: "auto", label: "自动" },
  { value: "scheduled", label: "定时" },
];
const TASK_MODE_FIELDS: { task: "danmaku" | "like" | "watch"; label: string }[] = [
  { task: "danmaku", label: "弹幕" },
  { task: "like", label: "点赞" },
  { task: "watch", label: "观看" },
];

// 与后端 ACCOUNT_OVERRIDE_FIELDS 保持一致，interval 与 danmaku_times 只走全局
const OVERRIDE_NUMBERS: OverrideField[] = [
  { name: "like_cd", label: "点赞间隔秒（-1 关闭）", min: -1 },
  { name: "danmaku_cd", label: "弹幕间隔秒", min: 0 },
  { name: "danmaku_count", label: "弹幕单轮条数（0 关闭）", min: 0 },
  { name: "danmaku_total", label: "弹幕每日上限", min: 0 },
  { name: "min_intimacy_threshold", label: "今日亲密度阈值（0 全做）", min: 0 },
  { name: "watchinglive_cd", label: "观看心跳间隔秒", min: 0 },
];
const OVERRIDE_LISTS: { name: keyof Settings; label: string }[] = [
  { name: "whitelist", label: "白名单（主播 uid，逗号分隔）" },
  { name: "blacklist", label: "黑名单（主播 uid，逗号分隔）" },
];

type OverrideFormValues = Record<string, number | boolean | string>;

// 名单与时刻以逗号文本编辑，提交时转为数组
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

function buildOverrides(values: OverrideFormValues): Partial<Settings> {
  const overrides: Record<string, unknown> = {};
  for (const field of OVERRIDE_NUMBERS) {
    if (values[`${field.name}_own`]) overrides[field.name] = values[field.name];
  }
  for (const field of OVERRIDE_LISTS) {
    if (values[`${field.name}_own`]) {
      overrides[field.name] = splitIds(String(values[`${field.name}_text`] ?? ""));
    }
  }
  return overrides as Partial<Settings>;
}

function OverrideNumberItem({ name, label, min }: OverrideField) {
  const own = Form.useWatch(`${name}_own`) as boolean | undefined;
  return (
    <Col xs={24} md={12}>
      <Form.Item label={label} style={{ marginBottom: 8 }}>
        <Space>
          <Form.Item name={`${name}_own`} valuePropName="checked" noStyle>
            <Checkbox>单独设置</Checkbox>
          </Form.Item>
          <Form.Item name={name} noStyle>
            <InputNumber min={min} disabled={!own} style={{ width: 160 }} />
          </Form.Item>
        </Space>
      </Form.Item>
    </Col>
  );
}

// 单个任务的触发模式选择；定时模式下展开该任务的触发时刻输入
function TaskModeItem({ task, label }: { task: "danmaku" | "like" | "watch"; label: string }) {
  const mode = Form.useWatch(`${task}_mode`) as TaskMode | undefined;
  return (
    <Col xs={24} md={8}>
      <Form.Item label={`${label}触发模式`} name={`${task}_mode`} rules={[{ required: true }]}>
        <Select options={TASK_MODE_OPTIONS} />
      </Form.Item>
      {mode === "scheduled" && (
        <Form.Item
          name={`${task}_times_text`}
          label={`${label}触发时刻（HH:MM，逗号分隔）`}
          rules={[{ required: true, message: "定时模式至少填写一个时刻" }]}
        >
          <Input placeholder="04:00, 10:00" />
        </Form.Item>
      )}
    </Col>
  );
}

function OverrideListItem({ name, label }: { name: keyof Settings; label: string }) {
  const own = Form.useWatch(`${name}_own`) as boolean | undefined;
  return (
    <Form.Item label={label} style={{ marginBottom: 8 }}>
      <Space orientation="vertical" style={{ width: "100%" }}>
        <Form.Item name={`${name}_own`} valuePropName="checked" noStyle>
          <Checkbox>单独设置</Checkbox>
        </Form.Item>
        <Form.Item name={`${name}_text`} noStyle>
          <Input disabled={!own} placeholder="空 = 不启用" />
        </Form.Item>
      </Space>
    </Form.Item>
  );
}

export default function SettingsPage() {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [addForm] = Form.useForm<{ access_key: string }>();
  const [overrideForm] = Form.useForm<OverrideFormValues>();
  const [overrideTarget, setOverrideTarget] = useState<Account | null>(null);
  const [testing, setTesting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [data, accountList] = await Promise.all([
      api<Settings>("/api/settings"),
      api<Account[]>("/api/accounts"),
    ]);
    form.setFieldsValue({
      ...data,
      whitelist_text: joinList(data.whitelist),
      blacklist_text: joinList(data.blacklist),
      danmaku_times_text: joinList(data.danmaku_times),
      like_times_text: joinList(data.like_times),
      watch_times_text: joinList(data.watch_times),
    });
    setSettings(data);
    setAccounts(accountList);
  }, [form]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (values: FormValues) => {
    const {
      whitelist_text,
      blacklist_text,
      danmaku_times_text,
      like_times_text,
      watch_times_text,
      ...rest
    } = values;
    const payload: Settings = {
      ...rest,
      whitelist: splitIds(whitelist_text ?? ""),
      blacklist: splitIds(blacklist_text ?? ""),
      danmaku_times: splitTimes(danmaku_times_text ?? ""),
      like_times: splitTimes(like_times_text ?? ""),
      watch_times: splitTimes(watch_times_text ?? ""),
    };
    try {
      const saved = await api<Settings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify(payload),
      });
      setSettings(saved);
      message.success("配置已保存");
    } catch (e) {
      message.error(`保存失败: ${e}`);
    }
  };

  const testKey = async (access_key: string): Promise<{ uid: number; name: string } | null> => {
    setTesting(true);
    try {
      const result = await api<{ uid: number; name: string }>("/api/accounts/test", {
        method: "POST",
        body: JSON.stringify({ access_key }),
      });
      message.success(`access_key 可用：${result.name}（uid ${result.uid}）`);
      return result;
    } catch (e) {
      message.error(`access_key 不可用: ${e}`);
      return null;
    } finally {
      setTesting(false);
    }
  };

  const addAccount = async (values: { access_key: string }) => {
    setAdding(true);
    try {
      const account = await api<Account>("/api/accounts", {
        method: "POST",
        body: JSON.stringify({ access_key: values.access_key.trim() }),
      });
      message.success(`已添加 ${account.name}`);
      addForm.resetFields();
      load();
    } catch (e) {
      message.error(`添加失败: ${e}`);
    } finally {
      setAdding(false);
    }
  };

  // 账号级操作统一按 uid 加锁，避免同一行重复点击
  const runAccountAction = async (account: Account, action: string, request: () => Promise<unknown>, done: string) => {
    const key = `${account.uid}:${action}`;
    setBusy(key);
    try {
      await request();
      message.success(done);
      await load();
    } catch (e) {
      message.error(`${done}失败: ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const toggleEnabled = (account: Account, enabled: boolean) =>
    runAccountAction(
      account,
      "enabled",
      () =>
        api(`/api/accounts/${account.uid}`, {
          method: "PATCH",
          body: JSON.stringify({ enabled }),
        }),
      enabled ? `已启用 ${account.name}` : `已停用 ${account.name}`
    );

  const testAccount = (account: Account) =>
    runAccountAction(
      account,
      "test",
      () => api(`/api/accounts/${account.uid}/test`, { method: "POST" }),
      `${account.name} 校验通过`
    );

  const runTasks = (account: Account) =>
    runAccountAction(
      account,
      "run",
      () =>
        api("/api/tasks/run", {
          method: "POST",
          body: JSON.stringify({ task: "all", account: account.name }),
        }),
      `已为 ${account.name} 触发任务`
    );

  const removeAccount = (account: Account) =>
    runAccountAction(
      account,
      "remove",
      () => api(`/api/accounts/${account.uid}`, { method: "DELETE" }),
      `已删除 ${account.name}`
    );

  const openOverrides = (account: Account) => {
    if (!settings) return;
    setOverrideTarget(account);
    const values: OverrideFormValues = {};
    const overrides = account.overrides ?? {};
    for (const field of OVERRIDE_NUMBERS) {
      values[`${field.name}_own`] = field.name in overrides;
      values[field.name] = Number(overrides[field.name] ?? settings[field.name]);
    }
    for (const field of OVERRIDE_LISTS) {
      values[`${field.name}_own`] = field.name in overrides;
      const list = (overrides[field.name] ?? settings[field.name]) as number[];
      values[`${field.name}_text`] = joinList(list);
    }
    overrideForm.setFieldsValue(values);
  };

  const saveOverrides = async (values: OverrideFormValues) => {
    if (!overrideTarget) return;
    await runAccountAction(
      overrideTarget,
      "override",
      () =>
        api(`/api/accounts/${overrideTarget.uid}`, {
          method: "PATCH",
          body: JSON.stringify({ overrides: buildOverrides(values) }),
        }),
      `已保存 ${overrideTarget.name} 的单独配置`
    );
    setOverrideTarget(null);
  };

  const clearOverrides = async () => {
    if (!overrideTarget) return;
    await runAccountAction(
      overrideTarget,
      "override",
      () =>
        api(`/api/accounts/${overrideTarget.uid}`, {
          method: "PATCH",
          body: JSON.stringify({ overrides: {} }),
        }),
      `${overrideTarget.name} 已恢复跟随全局`
    );
    setOverrideTarget(null);
  };

  const isBusy = (account: Account, action: string) => busy === `${account.uid}:${action}`;

  const accountColumns: ColumnsType<Account> = [
    {
      title: "账号",
      key: "account",
      render: (_: unknown, record: Account) => (
        <Space orientation="vertical" size={0}>
          <Typography.Text strong>{record.name || "未获取昵称"}</Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            uid {record.uid || "-"}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "access_key",
      dataIndex: "access_key",
      render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
    },
    {
      title: "牌子数",
      dataIndex: "rooms",
      width: 90,
      align: "center",
    },
    {
      title: "单独配置",
      key: "overrides",
      width: 110,
      align: "center",
      render: (_: unknown, record: Account) =>
        Object.keys(record.overrides ?? {}).length > 0 ? (
          <Typography.Text mark>已覆盖</Typography.Text>
        ) : (
          <Typography.Text type="secondary">跟随全局</Typography.Text>
        ),
    },
    {
      title: "启用",
      key: "enabled",
      width: 90,
      align: "center",
      render: (_: unknown, record: Account) => (
        <Switch
          size="small"
          checked={record.enabled}
          loading={isBusy(record, "enabled")}
          onChange={(checked) => toggleEnabled(record, checked)}
        />
      ),
    },
    {
      title: "操作",
      key: "actions",
      width: 280,
      render: (_: unknown, record: Account) => (
        <Space size={4} wrap>
          <Button
            size="small"
            loading={isBusy(record, "test")}
            onClick={() => testAccount(record)}
          >
            测试
          </Button>
          <Button
            size="small"
            type="primary"
            ghost
            disabled={!record.enabled}
            loading={isBusy(record, "run")}
            onClick={() => runTasks(record)}
          >
            执行任务
          </Button>
          <Button size="small" onClick={() => openOverrides(record)}>
            单独配置
          </Button>
          <Popconfirm
            title="删除账号"
            description={`确认删除 ${record.name || record.uid}？`}
            onConfirm={() => removeAccount(record)}
          >
            <Button size="small" danger loading={isBusy(record, "remove")}>
              删除
            </Button>
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      <Card title="任务配置">
        <Form form={form} layout="vertical" onFinish={save}>
          <Row gutter={24}>
            <Col xs={24} md={6}>
              <Form.Item
                name="like_cd"
                label="点赞间隔秒（-1 关闭，每个开播房间每天上报 1 次）"
                rules={[{ required: true }]}
              >
                <InputNumber min={-1} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item name="danmaku_cd" label="弹幕间隔秒" rules={[{ required: true }]}>
                <InputNumber min={0} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item
                name="danmaku_count"
                label="弹幕单轮条数（0 关闭）"
                rules={[{ required: true }]}
              >
                <InputNumber min={0} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item name="danmaku_total" label="弹幕每日上限" rules={[{ required: true }]}>
                <InputNumber min={0} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item name="watchinglive_cd" label="观看心跳间隔秒" rules={[{ required: true }]}>
                <InputNumber min={0} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item
                name="min_intimacy_threshold"
                label="今日亲密度阈值（达标跳过，0 全做）"
                rules={[{ required: true }]}
              >
                <InputNumber min={0} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item name="interval" label="状态刷新间隔秒" rules={[{ required: true }]}>
                <InputNumber min={10} style={{ width: "100%" }} />
              </Form.Item>
            </Col>
          </Row>
          <Row gutter={24}>
            {TASK_MODE_FIELDS.map((field) => (
              <TaskModeItem key={field.task} {...field} />
            ))}
          </Row>
          <Form.Item
            name="whitelist_text"
            label="白名单（主播 uid，逗号分隔，非空时只做名单内）"
          >
            <Input placeholder="空 = 全部执行" />
          </Form.Item>
          <Form.Item name="blacklist_text" label="黑名单（主播 uid，逗号分隔）">
            <Input />
          </Form.Item>
          <Button type="primary" htmlType="submit">
            保存
          </Button>
        </Form>
      </Card>

      <Card
        title="账号"
        extra={
          <Typography.Text type="secondary">
            添加后自动获取昵称与 uid；停用后不参与调度与手动执行
          </Typography.Text>
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="access_key 仅用于请求 B 站接口，列表中只显示脱敏值"
        />
        <Table
          size="small"
          rowKey="uid"
          columns={accountColumns}
          dataSource={accounts}
          pagination={false}
          locale={{ emptyText: "暂无账号，请在下方添加" }}
        />
        <Typography.Title level={5} style={{ marginTop: 24 }}>
          添加账号
        </Typography.Title>
        <Form form={addForm} layout="vertical" onFinish={addAccount}>
          <Row gutter={24}>
            <Col xs={24} md={12}>
              <Form.Item
                name="access_key"
                label="access_key"
                rules={[{ required: true, message: "请输入 access_key" }]}
              >
                <Input.Password placeholder="登录后获取的 access_key" />
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item label=" ">
                <Button
                  block
                  loading={testing}
                  onClick={() => testKey((addForm.getFieldValue("access_key") ?? "").trim())}
                >
                  测试可用性
                </Button>
              </Form.Item>
            </Col>
            <Col xs={24} md={6}>
              <Form.Item label=" ">
                <Button type="primary" htmlType="submit" block loading={adding}>
                  添加
                </Button>
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Card>

      <Drawer
        title={overrideTarget ? `单独配置：${overrideTarget.name}` : "单独配置"}
        open={overrideTarget !== null}
        onClose={() => setOverrideTarget(null)}
        width={560}
        destroyOnHidden
        extra={
          <Popconfirm
            title="恢复跟随全局"
            description="清除该账号的全部单独配置？"
            onConfirm={clearOverrides}
          >
            <Button size="small" disabled={!overrideTarget || Object.keys(overrideTarget.overrides ?? {}).length === 0}>
              清除覆盖
            </Button>
          </Popconfirm>
        }
      >
        <Alert
          type="info"
          showIcon
          style={{ marginBottom: 16 }}
          message="勾选“单独设置”的项按此处值执行，未勾选的项跟随全局配置"
        />
        <Form form={overrideForm} layout="vertical" onFinish={saveOverrides}>
          <Row gutter={16}>
            {OVERRIDE_NUMBERS.map((field) => (
              <OverrideNumberItem key={field.name} {...field} />
            ))}
          </Row>
          {OVERRIDE_LISTS.map((field) => (
            <OverrideListItem key={field.name} {...field} />
          ))}
          <Space style={{ marginTop: 8 }}>
            <Button
              type="primary"
              htmlType="submit"
              loading={overrideTarget ? isBusy(overrideTarget, "override") : false}
            >
              保存
            </Button>
            <Button onClick={() => setOverrideTarget(null)}>取消</Button>
          </Space>
        </Form>
      </Drawer>
    </Flex>
  );
}
