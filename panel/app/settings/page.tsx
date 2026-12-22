"use client";

import { api } from "@/lib/api";
import {
  App,
  Button,
  Card,
  Col,
  Flex,
  Form,
  Input,
  InputNumber,
  Popconfirm,
  Row,
  Switch,
  Table,
  Typography,
} from "antd";
import { useCallback, useEffect, useState } from "react";
import type { ColumnsType } from "antd/es/table";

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

type FormValues = Omit<Settings, "whitelist" | "blacklist" | "danmaku_times"> & {
  whitelist_text: string;
  blacklist_text: string;
  danmaku_times_text: string;
};

const accountColumns = (
  onRemove: (name: string) => void
): ColumnsType<Account> => [
  { title: "名称", dataIndex: "name", width: 160 },
  {
    title: "access_key",
    dataIndex: "access_key",
    render: (value: string) => (
      <Typography.Text code>{value}</Typography.Text>
    ),
  },
  {
    title: "操作",
    key: "actions",
    width: 100,
    render: (_: unknown, record: Account) => (
      <Popconfirm
        title="删除账号"
        description={`确认删除 ${record.name}？`}
        onConfirm={() => onRemove(record.name)}
      >
        <Button danger size="small">
          删除
        </Button>
      </Popconfirm>
    ),
  },
];

export default function SettingsPage() {
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [addForm] = Form.useForm<{ name: string; access_key: string }>();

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
    });
    setAccounts(accountList);
  }, [form]);

  useEffect(() => {
    load();
  }, [load]);

  const save = async (values: FormValues) => {
    const { whitelist_text, blacklist_text, danmaku_times_text, ...rest } = values;
    const payload: Settings = {
      ...rest,
      whitelist: splitIds(whitelist_text ?? ""),
      blacklist: splitIds(blacklist_text ?? ""),
      danmaku_times: splitTimes(danmaku_times_text ?? ""),
    };
    try {
      await api("/api/settings", { method: "PUT", body: JSON.stringify(payload) });
      message.success("设置已保存");
    } catch (e) {
      message.error(`保存失败: ${e}`);
    }
  };

  const addAccount = async (values: { name: string; access_key: string }) => {
    try {
      await api("/api/accounts", {
        method: "POST",
        body: JSON.stringify(values),
      });
      message.success("账号已添加");
      addForm.resetFields();
      load();
    } catch (e) {
      message.error(`添加失败: ${e}`);
    }
  };

  const removeAccount = async (name: string) => {
    await api(`/api/accounts/${encodeURIComponent(name)}`, { method: "DELETE" });
    message.success(`已删除 ${name}`);
    load();
  };

  return (
    <Flex vertical gap={16}>
      <Card title="任务配置">
        <Form form={form} layout="vertical" onFinish={save}>
          <Row gutter={24}>
            <Col xs={24} md={6}>
              <Form.Item
                name="like_cd"
                label="点赞间隔秒（-1 关闭，总量固定 300）"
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
              <Form.Item name="watchinglive" label="观看挂机" valuePropName="checked">
                <Switch />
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
          <Form.Item name="danmaku_times_text" label="弹幕触发时刻（HH:MM，逗号分隔）">
            <Input placeholder="04:00,10:00,18:00" />
          </Form.Item>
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

      <Card title="账号">
        <Table
          size="small"
          rowKey="name"
          columns={accountColumns(removeAccount)}
          dataSource={accounts}
          pagination={false}
        />
        <Typography.Title level={5} style={{ marginTop: 24 }}>
          添加账号
        </Typography.Title>
        <Form form={addForm} layout="vertical" onFinish={addAccount}>
          <Row gutter={24}>
            <Col xs={24} md={8}>
              <Form.Item name="name" label="名称" rules={[{ required: true }]}>
                <Input />
              </Form.Item>
            </Col>
            <Col xs={24} md={12}>
              <Form.Item name="access_key" label="access_key" rules={[{ required: true }]}>
                <Input.Password />
              </Form.Item>
            </Col>
            <Col xs={24} md={4}>
              <Form.Item label=" ">
                <Button type="primary" htmlType="submit" block>
                  添加
                </Button>
              </Form.Item>
            </Col>
          </Row>
        </Form>
      </Card>
    </Flex>
  );
}
