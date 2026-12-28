// panel/app/settings/page.tsx
"use client";

import { api } from "@/lib/api";
import type { Account, AccountMedals, Settings, TaskMode } from "@/lib/types";
import {
  App,
  Button,
  Card,
  Checkbox,
  Drawer,
  Flex,
  Form,
  Input,
  InputNumber,
  Modal,
  Popconfirm,
  Segmented,
  Select,
  Slider,
  Space,
  Switch,
  Table,
  Tag,
  TimePicker,
  Tooltip,
  Typography,
} from "antd";
import { ArrowDownOutlined, ArrowUpOutlined, CloseOutlined } from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnsType } from "antd/es/table";

type ListField = "whitelist" | "blacklist";
type TimesField = "danmaku_times" | "like_times" | "watch_times";

// 时刻在表单中以标签数组编辑，提交时校验格式；序号区间以两端可空的数组编辑，提交时归一
type FormValues = Omit<Settings, TimesField | "danmaku_emote_range"> & Record<TimesField, string[]> & {
  danmaku_emote_range: (number | null)[];
};

type TaskKey = "danmaku" | "like" | "watch";

type OverrideField = { name: keyof Settings; label: string; min: number; unit?: string; help?: string };

// 选择器里可选的房间，来自各账号已缓存的粉丝牌列表
type PickedRoom = { room_id: number; anchor_id: number; nick: string };
// 以房间号或主播 uid 为键的选择器模式
type PickerField = "watch_order_rooms" | "whitelist" | "blacklist";

// 观看顺序里每个房间固定观看的分钟数，与后端 WATCH_ORDER_MINUTES 一致
const WATCH_ORDER_MINUTES = 150;

// 按开始时刻估算到 24:00 能排几个房间，未设置开始时刻时返回 null 表示不限制
function watchOrderCapacity(start: string | undefined): number | null {
  if (!start || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) return null;
  const minutes = Number(start.slice(0, 2)) * 60 + Number(start.slice(3));
  return Math.max(Math.floor((1440 - minutes) / WATCH_ORDER_MINUTES), 0);
}

// 添加账号的草稿行只存在于前端，保存成功后由服务端返回的账号替代
type DraftRow = Account & { draftId: number };
type AccountRow = Account | DraftRow;

const DRAFTS_SUBMIT = "drafts:submit";
const draftField = (draftId: number) => `draft_${draftId}`;
const draftKey = (draftId: number) => `draft-${draftId}`;
const isDraft = (row: AccountRow): row is DraftRow => "draftId" in row;
const rowKey = (row: AccountRow) => (isDraft(row) ? draftKey(row.draftId) : String(row.uid));

const TASK_MODE_OPTIONS: { value: TaskMode; label: string }[] = [
  { value: "manual", label: "手动" },
  { value: "auto", label: "自动" },
  { value: "scheduled", label: "定时" },
];
// 观看没有定时模式，按顺序定时观看由观看顺序的开始时间单独控制
const WATCH_MODE_OPTIONS = TASK_MODE_OPTIONS.filter((option) => option.value !== "scheduled");
const TASK_MODE_FIELDS: { task: TaskKey; label: string }[] = [
  { task: "danmaku", label: "弹幕" },
  { task: "like", label: "点赞" },
  { task: "watch", label: "观看" },
];

// 与后端 ACCOUNT_OVERRIDE_FIELDS 保持一致，模式、时刻与 interval 只走全局
const OVERRIDE_NUMBERS: OverrideField[] = [
  { name: "like_cd", label: "点赞间隔", min: -1, unit: "秒", help: "-1 表示关闭" },
  { name: "like_rounds", label: "点赞轮数", min: 1, unit: "轮", help: "每个房间每天上报的轮数" },
  { name: "danmaku_cd", label: "弹幕发送间隔", min: 0, unit: "秒" },
  { name: "danmaku_count", label: "单轮弹幕条数", min: 0, unit: "条", help: "0 表示关闭" },
  { name: "danmaku_total", label: "每日弹幕上限", min: 0, unit: "条", help: "每个房间每天最多发送的弹幕条数，不超过任务面板上限" },
  { name: "watchinglive_cd", label: "观看心跳间隔", min: 0, unit: "秒" },
  { name: "min_intimacy_threshold", label: "今日亲密度阈值", min: 0, unit: "点", help: "0 表示不限制" },
];
const OVERRIDE_LISTS: { name: ListField; label: string }[] = [
  { name: "whitelist", label: "白名单（主播 uid，逗号分隔）" },
  { name: "blacklist", label: "黑名单（主播 uid，逗号分隔）" },
];

const FIELD_LABELS: Record<string, string> = {
  like_rounds: "点赞轮数",
  danmaku_mode: "弹幕模式",
  like_mode: "点赞模式",
  watch_mode: "观看模式",
  danmaku_times: "弹幕时刻",
  like_times: "点赞时刻",
  watch_times: "观看时刻",
  like_cd: "点赞间隔",
  danmaku_cd: "弹幕间隔",
  danmaku_count: "单轮弹幕",
  danmaku_total: "弹幕上限",
  danmaku_pool: "弹幕内容",
  danmaku_emote_range: "粉丝团表情",
  watchinglive_cd: "心跳间隔",
  min_intimacy_threshold: "亲密度阈值",
  whitelist: "白名单",
  blacklist: "黑名单",
  interval: "轮询间隔",
};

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
    .map((t) => (t.length === 4 ? `0${t}` : t))
    .filter((t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t))
    .sort();
}

function toFormValues(settings: Settings): FormValues {
  return { ...settings };
}

function toSettings(values: FormValues): Settings {
  return {
    ...values,
    danmaku_times: [...values.danmaku_times].map(normalizeTime).filter(Boolean).sort(),
    like_times: [...values.like_times].map(normalizeTime).filter(Boolean).sort(),
    watch_times: [...values.watch_times].map(normalizeTime).filter(Boolean).sort(),
    danmaku_pool: [...new Set((values.danmaku_pool ?? []).map((s) => s.trim()).filter(Boolean))],
    danmaku_emote_range: toRange(values.danmaku_emote_range),
    watch_order_rooms: [...new Set((values.watch_order_rooms ?? []).map(Number).filter((n) => n > 0))],
  };
}

// 区间两端都为不小于 1 的整数且止不小于起才生效，否则视为未配置
function toRange(value: (number | null)[] | undefined): number[] {
  const [start, end] = value ?? [];
  if (start && end && start >= 1 && end >= start) return [start, end];
  return [];
}

// 接受 H:MM 与 HH:MM，其余格式丢弃
function normalizeTime(t: string): string {
  const m = /^(\d{1,2}):(\d{2})$/.exec(t.trim());
  if (!m) return "";
  const h = Number(m[1]);
  if (h > 23 || Number(m[2]) > 59) return "";
  return `${String(h).padStart(2, "0")}:${m[2]}`;
}

function sameList(a: (string | number)[], b: (string | number)[], key: string): boolean {
  if (key === "whitelist" || key === "blacklist") return joinList([...a].sort()) === joinList([...b].sort());
  return joinList(a) === joinList(b);
}

function maskKey(accessKey: string): string {
  return accessKey.length > 8 ? `${accessKey.slice(0, 4)}****${accessKey.slice(-4)}` : "****";
}

function avatarText(name: string): string {
  return (name || "?").slice(0, 1);
}

function changedKeys(draft: FormValues, saved: Settings): string[] {
  // 以服务端返回的全部字段为准，新增设置项不需要再手动登记
  const keys = Object.keys(saved) as (keyof Settings)[];
  const current = toSettings(draft);
  return keys.filter((key) => {
    const a = current[key];
    const b = saved[key];
    if (Array.isArray(a) && Array.isArray(b)) return !sameList(a, b, key);
    return a !== b;
  });
}

function splitOverrideIds(text: string): number[] | null {
  const tokens = text.split(/[,，\s]+/).filter(Boolean);
  if (tokens.some((t) => !/^\d+$/.test(t) || Number(t) <= 0)) return null;
  return [...new Set(tokens.map(Number))];
}

// 数字项左侧为名称与说明，右侧为控件
function SettingRow({
  label,
  desc,
  children,
}: {
  label: React.ReactNode;
  desc?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Flex align="flex-start" justify="space-between" gap={24} wrap style={{ padding: "14px 0" }}>
      <Flex vertical gap={4} style={{ minWidth: 200, flex: 1 }}>
        <Typography.Text strong>{label}</Typography.Text>
        {desc ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {desc}
          </Typography.Text>
        ) : null}
      </Flex>
      <Flex align="center" gap={8} wrap style={{ flexShrink: 0 }}>
        {children}
      </Flex>
    </Flex>
  );
}

// 定时模式下在下方展开时刻输入
// 定时模式用时间选择器逐个添加时刻，已添加的以可关闭标签展示，表单里存 HH:MM 字符串数组
function ModeCard({ task, label, onChange }: { task: TaskKey; label: string; onChange: () => void }) {
  const form = Form.useFormInstance();
  const mode = Form.useWatch(`${task}_mode`) as TaskMode | undefined;
  const times = (Form.useWatch(`${task}_times`) as string[] | undefined) ?? [];
  const setTimes = (next: string[]) => {
    form.setFieldValue(`${task}_times`, [...new Set(next)].sort());
    onChange();
  };
  return (
    <Flex vertical gap={12}>
      <Typography.Text strong>{label}任务</Typography.Text>
      <Form.Item name={`${task}_mode`} noStyle>
        <Segmented options={task === "watch" ? WATCH_MODE_OPTIONS : TASK_MODE_OPTIONS} block />
      </Form.Item>
      {mode === "scheduled" ? (
        <>
          <Form.Item
            name={`${task}_times`}
            hidden
            rules={[{ validator: (_, value: string[]) => (value ?? []).length > 0 ? Promise.resolve() : Promise.reject(new Error("定时模式至少选择一个时刻")) }]}
          >
            <Input />
          </Form.Item>
          <Flex align="center" gap={8} wrap>
            {times.map((t) => (
              <Tag key={t} closable onClose={() => setTimes(times.filter((x) => x !== t))}>
                {t}
              </Tag>
            ))}
            <TimePicker
              format="HH:mm"
              minuteStep={5}
              needConfirm={false}
              allowClear={false}
              placeholder="添加时刻"
              onChange={(value: Dayjs | null) => value && setTimes([...times, value.format("HH:mm")])}
              style={{ width: 120 }}
            />
          </Flex>
        </>
      ) : null}
    </Flex>
  );
}

// 房间选择器：从已缓存的粉丝牌房间里搜索添加，已选列表可调顺序，确定时按当前顺序回写表单字段
function RoomPickerModal({
  open,
  title,
  rooms,
  mode,
  value,
  limit,
  onCancel,
  onOk,
}: {
  open: boolean;
  title: string;
  rooms: PickedRoom[];
  mode: "room" | "anchor";
  value: number[];
  // 最多可选数量，观看顺序按开始时刻到 24:00 的可排数限制，null 为不限制
  limit: number | null;
  onCancel: () => void;
  onOk: (ids: number[]) => void;
}) {
  const keyOf = (room: PickedRoom) => (mode === "room" ? room.room_id : room.anchor_id);
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => {
    if (open) setPicked(value);
  }, [open, value]);
  const label = new Map(rooms.map((room) => [keyOf(room), room]));
  const full = limit !== null && picked.length >= limit;
  const move = (index: number, delta: number) =>
    setPicked((prev) => {
      const next = [...prev];
      [next[index], next[index + delta]] = [next[index + delta], next[index]];
      return next;
    });
  return (
    <Modal open={open} title={title} onCancel={onCancel} onOk={() => onOk(picked)} okText="确定" cancelText="取消" width={520}>
      {limit !== null ? (
        <Typography.Text type="secondary" style={{ fontSize: 12, display: "block", marginBottom: 8 }}>
          {full
            ? `已排满，到 24:00 最多可排 ${limit} 个房间`
            : `到 24:00 还可添加 ${limit - picked.length} 个房间，空余位置会按亲密度自动补排`}
        </Typography.Text>
      ) : null}
      <Select
        showSearch
        value={null}
        disabled={full}
        placeholder={full ? "已排满" : "搜索主播昵称或房间号后添加"}
        optionFilterProp="label"
        options={rooms
          .filter((room) => !picked.includes(keyOf(room)))
          .map((room) => ({ value: keyOf(room), label: `${room.nick || "未知"} · ${room.room_id}` }))}
        onChange={(key: number | null) => key != null && setPicked((prev) => [...prev, key])}
        style={{ width: "100%", marginBottom: 12 }}
      />
      <Flex vertical gap={6}>
        {picked.length === 0 ? (
          <Typography.Text type="secondary">尚未选择</Typography.Text>
        ) : null}
        {picked.map((key, index) => (
          <Flex key={key} align="center" gap={4}>
            <Typography.Text style={{ flex: 1 }}>
              {index + 1}. {label.get(key)?.nick || "未知"}
              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                {mode === "room" ? `房间 ${key}` : `UID ${key}`}
              </Typography.Text>
            </Typography.Text>
            <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={index === 0} onClick={() => move(index, -1)} />
            <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={index === picked.length - 1} onClick={() => move(index, 1)} />
            <Button size="small" type="text" danger icon={<CloseOutlined />} onClick={() => setPicked((prev) => prev.filter((k) => k !== key))} />
          </Flex>
        ))}
      </Flex>
    </Modal>
  );
}

// 以按钮形式展示已选数量，点击打开选择器；字段本身用隐藏输入注册进表单
function RoomPickField({
  field,
  text,
  limit,
  onPick,
}: {
  field: PickerField;
  text: string;
  // 可排总数，仅观看顺序在有开始时间且开启补位时传入
  limit?: number | null;
  onPick: (field: PickerField) => void;
}) {
  const value = Form.useWatch(field) as number[] | undefined;
  const count = value?.length ?? 0;
  const label =
    count > 0
      ? `已选 ${count}${limit != null ? ` / 可排 ${limit}` : ""} 个${text}，点击编辑`
      : limit != null
        ? `可排 ${limit} 个${text}，点击选择`
        : `选择${text}`;
  return (
    <>
      <Form.Item name={field} hidden />
      <Button onClick={() => onPick(field)}>{label}</Button>
    </>
  );
}

// 弹幕内容在弹窗里编辑：文字逐行填写，粉丝团表情按序号区间取用；确定时去空去重并校验区间后回写
function DanmakuContentModal({
  open,
  pool,
  emoteRange,
  onCancel,
  onOk,
}: {
  open: boolean;
  pool: string[];
  emoteRange: (number | null)[];
  onCancel: () => void;
  onOk: (pool: string[], emoteRange: (number | null)[]) => void;
}) {
  const { message } = App.useApp();
  const [text, setText] = useState("");
  const [range, setRange] = useState<(number | null)[]>([]);
  useEffect(() => {
    if (open) {
      setText(pool.join("\n"));
      setRange(emoteRange);
    }
  }, [open, pool, emoteRange]);
  const submit = () => {
    const [start, end] = range;
    const partial = (start == null) !== (end == null);
    const invalid = start != null && end != null && (start < 1 || end < start);
    if (partial || invalid) {
      message.error("粉丝团表情序号需填写完整的起止，且止序号不小于起序号");
      return;
    }
    onOk([...new Set(text.split("\n").map((s) => s.trim()).filter(Boolean))], range);
  };
  return (
    <Modal open={open} title="弹幕内容" onCancel={onCancel} onOk={submit} okText="确定" cancelText="取消">
      <Typography.Text strong>文字弹幕</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12 }}>
        每行一条，发送时与粉丝团表情一起随机取用
      </Typography.Paragraph>
      <Input.TextArea rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder="每行一条弹幕" />
      <Flex align="center" gap={8} style={{ marginTop: 16 }}>
        <Typography.Text strong>粉丝团表情</Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          按直播间表情顺序取序号，留空不使用
        </Typography.Text>
      </Flex>
      <RangeInput value={range} onChange={setRange} />
    </Modal>
  );
}

function NumField({ name, min, unit }: { name: keyof Settings; min: number; unit?: string }) {
  return (
    <Form.Item name={name} noStyle rules={[{ required: true, message: "请填写数值" }]}>
      <InputNumber min={min} addonAfter={unit} style={{ width: 160 }} />
    </Form.Item>
  );
}

// 序号区间控件：值为 [起, 止]，任一端清空后以 null 占位，由提交时的归一与校验处理
function RangeInput({ value, onChange }: { value?: (number | null)[]; onChange?: (value: (number | null)[]) => void }) {
  const update = (index: number, item: number | null) => {
    const next: (number | null)[] = [value?.[0] ?? null, value?.[1] ?? null];
    next[index] = item;
    onChange?.(next);
  };
  return (
    <Flex align="center" gap={8}>
      <span>第</span>
      <InputNumber min={1} precision={0} value={value?.[0] ?? null} onChange={(item) => update(0, item)} placeholder="起" style={{ width: 96 }} />
      <span>~</span>
      <InputNumber min={1} precision={0} value={value?.[1] ?? null} onChange={(item) => update(1, item)} placeholder="止" style={{ width: 96 }} />
      <span>个</span>
    </Flex>
  );
}

// 覆盖项左侧为「单独设置」开关，右侧为值；未勾选时只读展示全局值
type OverrideCommon = { own: boolean; setOwn: (own: boolean) => void };

function OverrideItem({ label, own, setOwn, children }: OverrideCommon & { label: string; children: React.ReactNode }) {
  return (
    <Flex align="center" justify="space-between" gap={16} style={{ padding: "10px 0", borderBottom: "1px solid var(--ant-color-border-secondary)" }}>
      <Checkbox checked={own} onChange={(e) => setOwn(e.target.checked)}>
        {label}
      </Checkbox>
      {children}
    </Flex>
  );
}

function OverrideNumberItem({ name, label, min, unit, help }: OverrideField) {
  const formInstance = Form.useFormInstance();
  const own = Form.useWatch(`${String(name)}_own`) as boolean | undefined;
  const value = Form.useWatch(name) as number | undefined;
  return (
    <OverrideItem label={label} own={!!own} setOwn={(v) => formInstance.setFieldValue(`${String(name)}_own`, v)}>
      <Tooltip title={own ? help : undefined}>
        <InputNumber
          value={value}
          min={min}
          addonAfter={unit}
          style={{ width: 160 }}
          disabled={!own}
          onChange={(v) => formInstance.setFieldValue(name, typeof v === "number" ? v : min)}
        />
      </Tooltip>
    </OverrideItem>
  );
}

function OverrideListItem({ name, label }: { name: ListField; label: string }) {
  const formInstance = Form.useFormInstance();
  const own = Form.useWatch(`${name}_own`) as boolean | undefined;
  const text = Form.useWatch(`${name}_text`) as string | undefined;
  return (
    <OverrideItem label={label} own={!!own} setOwn={(v) => formInstance.setFieldValue(`${name}_own`, v)}>
      <Input
        value={text}
        style={{ width: 260 }}
        disabled={!own}
        placeholder="空 = 不启用"
        onChange={(e) => formInstance.setFieldValue(`${name}_text`, e.target.value)}
      />
    </OverrideItem>
  );
}

type EditableCellProps = React.HTMLAttributes<HTMLElement> & {
  editing?: boolean;
  name?: string;
  onPressEnter?: () => void;
};

// 可编辑单元格：editing 时渲染表单控件，否则保留列原本的内容
function EditableCell({ editing, name, onPressEnter, children, ...restProps }: EditableCellProps) {
  return (
    <td {...restProps}>
      {editing && name ? (
        <Form.Item name={name} rules={[{ required: true, whitespace: true, message: "请输入 access_key" }]} style={{ margin: 0 }}>
          <Input.Password placeholder="请输入 access_key" autoComplete="off" onPressEnter={onPressEnter} />
        </Form.Item>
      ) : (
        children
      )}
    </td>
  );
}

// components 的引用必须保持稳定，否则表格每次渲染都会重建全部单元格
const TABLE_COMPONENTS = { body: { cell: EditableCell } };

function Dash() {
  return <Typography.Text type="secondary">-</Typography.Text>;
}

export default function SettingsPage() {
  const { message, modal } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [saved, setSaved] = useState<Settings | null>(null);
  const [draftForm] = Form.useForm<Record<string, string>>();
  const [drafts, setDrafts] = useState<DraftRow[]>([]);
  const draftIdRef = useRef(0);
  const [overrideForm] = Form.useForm();
  const [overrideTarget, setOverrideTarget] = useState<Account | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<FormValues | null>(null);
  const [likeCdBeforeOff, setLikeCdBeforeOff] = useState<number>(2);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [rooms, setRooms] = useState<PickedRoom[]>([]);
  const [picker, setPicker] = useState<PickerField | null>(null);
  const [poolOpen, setPoolOpen] = useState(false);
  const watchOrderStart = Form.useWatch("watch_order_start", form) as string | undefined;
  const watchOrderAutofill = Form.useWatch("watch_order_autofill", form) as boolean | undefined;
  // 可排总数按开始时刻到 24:00 估算；未填开始时间或关闭补位时不限制
  const watchOrderLimit =
    watchOrderAutofill !== false ? watchOrderCapacity(watchOrderStart) : null;

  const load = useCallback(async () => {
    const [data, accountList, medals] = await Promise.all([
      api<Settings>("/api/settings"),
      api<Account[]>("/api/accounts"),
      api<AccountMedals[]>("/api/medals").catch(() => []),
    ]);
    // 选择器用到的房间来自各账号已缓存的粉丝牌，按房间号去重
    const seen = new Set<number>();
    setRooms(
      medals
        .flatMap((item) => item.rooms)
        .filter((room) => !seen.has(room.room_id) && seen.add(room.room_id))
        .map((room) => ({ room_id: room.room_id, anchor_id: room.anchor_id, nick: room.nick })),
    );
    const values = toFormValues(data);
    form.setFieldsValue(values);
    setSaved(data);
    setDraft(values);
    setAccounts(accountList);
  }, [form]);

  useEffect(() => {
    load().catch((e: unknown) => message.error(`加载失败: ${e}`));
  }, [load, message]);

  const dirtyKeys = useMemo(() => (draft && saved ? changedKeys(draft, saved) : []), [draft, saved]);

  // 自动保存与手动保存共用：提交当前表单值，成功后以返回值回填表单
  const save = async (silent = false) => {
    if (saving) return;
    try {
      await form.validateFields();
    } catch {
      if (!silent) message.error("部分配置未通过校验，请检查标红项");
      return;
    }
    setSaving(true);
    setSaveError(false);
    try {
      // validateFields 只返回已挂载的字段，未展开的定时时刻需从完整表单值中取回
      const values = form.getFieldsValue(true) as FormValues;
      const result = await api<Settings>("/api/settings", {
        method: "PUT",
        body: JSON.stringify(toSettings(values)),
      });
      const next = toFormValues(result);
      form.setFieldsValue(next);
      setSaved(result);
      setDraft(next);
      if (!silent) message.success("配置已保存");
    } catch (e) {
      setSaveError(true);
      message.error(`保存失败: ${e}`);
    } finally {
      setSaving(false);
    }
  };

  // 失焦即保存：上下箭头、滚动等调节不会触发值变化事件，因此以失焦时的实际表单值为准
  const autosave = () => syncDraft();

  // 选择器确定后按返回顺序回写字段并触发自动保存
  const applyPicker = (ids: number[]) => {
    if (picker) {
      form.setFieldValue(picker, ids);
      syncDraft();
    }
    setPicker(null);
  };

  const applyPool = (pool: string[], emoteRange: (number | null)[]) => {
    form.setFieldValue("danmaku_pool", pool);
    form.setFieldValue("danmaku_emote_range", emoteRange);
    syncDraft();
    setPoolOpen(false);
  };

  const discard = () => {
    if (!saved) return;
    const values = toFormValues(saved);
    form.setFieldsValue(values);
    setDraft(values);
    setSaveError(false);
    message.info("已放弃未保存的修改");
  };

  // 值变化时刷新未保存数量；分段控制器与开关没有失焦事件，改动后直接保存
  const syncDraft = () => {
    if (!saved) return;
    const values = form.getFieldsValue(true) as FormValues;
    setDraft(values);
    if (changedKeys(values, saved).length > 0) save(true);
  };

  const testKey = async (key: string, accessKey: string) => {
    if (!accessKey) {
      message.error("请输入 access_key");
      return;
    }
    setBusy(`${key}:test`);
    try {
      const result = await api<{ uid: number; name: string }>("/api/accounts/test", {
        method: "POST",
        body: JSON.stringify({ access_key: accessKey }),
      });
      message.success(`access_key 可用：${result.name}（uid ${result.uid}）`);
    } catch (e) {
      message.error(`access_key 不可用: ${e}`);
    } finally {
      setBusy(null);
    }
  };

  const createAccount = async (accessKey: string) => {
    const account = await api<Account>("/api/accounts", {
      method: "POST",
      body: JSON.stringify({ access_key: accessKey }),
    });
    message.success(`已添加 ${account.name}`);
  };

  const addDraft = () => {
    draftIdRef.current += 1;
    const draftId = draftIdRef.current;
    setDrafts((prev) => [...prev, { uid: 0, name: "", access_key: "", enabled: false, overrides: {}, draftId }]);
  };

  const removeDraft = (draftId: number) => {
    setDrafts((prev) => prev.filter((row) => row.draftId !== draftId));
    draftForm.resetFields([draftField(draftId)]);
  };

  const draftValue = (draftId: number) => String(draftForm.getFieldValue(draftField(draftId)) ?? "").trim();

  // 校验失败时单元格内已标红，这里不再弹出提示
  const saveDraft = async (draftId: number) => {
    let accessKey: string;
    try {
      accessKey = (await draftForm.validateFields([draftField(draftId)]))[draftField(draftId)].trim();
    } catch {
      return;
    }
    setBusy(`${draftKey(draftId)}:save`);
    try {
      await createAccount(accessKey);
      removeDraft(draftId);
      await load();
    } catch (e) {
      message.error(`添加失败: ${e}`);
    } finally {
      setBusy(null);
    }
  };

  // 批量提交按行顺序请求，出错即停止，已成功的行移除、其余保留供修正后重试
  const submitDrafts = async () => {
    const added: number[] = [];
    setBusy(DRAFTS_SUBMIT);
    try {
      for (const { draftId } of drafts) {
        const accessKey = draftValue(draftId);
        if (!accessKey) continue;
        await createAccount(accessKey);
        added.push(draftId);
      }
    } catch (e) {
      message.error(`添加失败: ${e}`);
    } finally {
      setBusy(null);
    }
    if (added.length === 0) return;
    setDrafts((prev) => prev.filter((row) => !added.includes(row.draftId)));
    draftForm.resetFields(added.map(draftField));
    await load();
  };

  const resetDrafts = () => draftForm.resetFields(drafts.map((row) => draftField(row.draftId)));

  // 账号级操作统一按 uid 加锁，避免同一行重复点击
  const runAccountAction = async (account: Account, action: string, request: () => Promise<unknown>, done: string) => {
    const key = `${rowKey(account)}:${action}`;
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
      () => api(`/api/accounts/${account.uid}`, { method: "PATCH", body: JSON.stringify({ enabled }) }),
      enabled ? `已启用 ${account.name}` : `已停用 ${account.name}`
    );

  const testAccount = (account: Account) =>
    runAccountAction(account, "test", () => api(`/api/accounts/${account.uid}/test`, { method: "POST" }), `${account.name} 校验通过`);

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
    runAccountAction(account, "remove", () => api(`/api/accounts/${account.uid}`, { method: "DELETE" }), `已删除 ${account.name}`);

  const openOverrides = (account: Account) => {
    if (!saved) return;
    setOverrideTarget(account);
    const values: Record<string, number | boolean | string> = {};
    const overrides = account.overrides ?? {};
    for (const field of OVERRIDE_NUMBERS) {
      values[`${field.name}_own`] = field.name in overrides;
      values[field.name] = Number(overrides[field.name] ?? saved[field.name]);
    }
    for (const field of OVERRIDE_LISTS) {
      values[`${field.name}_own`] = field.name in overrides;
      const list = (overrides[field.name] ?? saved[field.name]) as number[];
      values[`${field.name}_text`] = joinList(list);
    }
    overrideForm.setFieldsValue(values);
  };

  const saveOverrides = async () => {
    if (!overrideTarget) return;
    const values = (await overrideForm.validateFields()) as Record<string, number | boolean | string>;
    const overrides: Record<string, unknown> = {};
    for (const field of OVERRIDE_NUMBERS) {
      if (values[`${field.name}_own`]) overrides[field.name] = values[field.name];
    }
    for (const field of OVERRIDE_LISTS) {
      if (!values[`${field.name}_own`]) continue;
      const ids = splitOverrideIds(String(values[`${field.name}_text`] ?? ""));
      if (!ids) {
        message.error(`${field.label}格式有误`);
        return;
      }
      overrides[field.name] = ids;
    }
    await runAccountAction(
      overrideTarget,
      "override",
      () =>
        api(`/api/accounts/${overrideTarget.uid}`, {
          method: "PATCH",
          body: JSON.stringify({ overrides }),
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

  const isBusy = (key: string, action: string) => busy === `${key}:${action}`;
  const submitting = busy === DRAFTS_SUBMIT;

  const accountColumns: ColumnsType<AccountRow> = [
    {
      title: "账号",
      key: "account",
      render: (_: unknown, record: AccountRow) =>
        isDraft(record) ? (
          <Typography.Text type="secondary">新账号</Typography.Text>
        ) : (
          <Flex align="center" gap={10}>
            <span
              style={{
                width: 28,
                height: 28,
                borderRadius: "50%",
                display: "grid",
                placeItems: "center",
                flexShrink: 0,
                fontSize: 12,
                fontWeight: 600,
                background: record.enabled ? "var(--ant-color-primary)" : "var(--ant-color-fill-secondary)",
                color: record.enabled ? "#fff" : "var(--ant-color-text-secondary)",
              }}
            >
              {avatarText(record.name)}
            </span>
            <Flex vertical gap={0}>
              <Typography.Text strong>{record.name || "未获取昵称"}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                uid {record.uid || "-"}
              </Typography.Text>
            </Flex>
          </Flex>
        ),
    },
    {
      title: "access_key",
      dataIndex: "access_key",
      onCell: (record: AccountRow): EditableCellProps =>
        isDraft(record) ? { editing: true, name: draftField(record.draftId), onPressEnter: () => saveDraft(record.draftId) } : {},
      render: (value: string) => <Typography.Text code>{maskKey(value)}</Typography.Text>,
    },
    {
      title: "牌子数",
      dataIndex: "rooms",
      width: 90,
      align: "center",
      render: (value: number | undefined, record: AccountRow) => (isDraft(record) ? <Dash /> : value),
    },
    {
      title: "单独配置",
      key: "overrides",
      width: 110,
      align: "center",
      render: (_: unknown, record: AccountRow) =>
        isDraft(record) ? (
          <Dash />
        ) : Object.keys(record.overrides ?? {}).length > 0 ? (
          <Tag color="processing">已覆盖 {Object.keys(record.overrides ?? {}).length} 项</Tag>
        ) : (
          <Typography.Text type="secondary">跟随全局</Typography.Text>
        ),
    },
    {
      title: "启用",
      key: "enabled",
      width: 80,
      align: "center",
      render: (_: unknown, record: AccountRow) =>
        isDraft(record) ? (
          <Dash />
        ) : (
          <Switch
            size="small"
            checked={record.enabled}
            loading={isBusy(rowKey(record), "enabled")}
            onChange={(checked) => toggleEnabled(record, checked)}
          />
        ),
    },
    {
      title: "操作",
      key: "actions",
      width: 230,
      render: (_: unknown, record: AccountRow) =>
        isDraft(record) ? (
          <Space size={0}>
            <Button
              size="small"
              type="link"
              loading={isBusy(draftKey(record.draftId), "test")}
              disabled={submitting}
              onClick={() => testKey(draftKey(record.draftId), draftValue(record.draftId))}
            >
              测试
            </Button>
            <Button
              size="small"
              type="link"
              loading={isBusy(draftKey(record.draftId), "save")}
              disabled={submitting}
              onClick={() => saveDraft(record.draftId)}
            >
              保存
            </Button>
            <Button size="small" type="link" danger disabled={submitting} onClick={() => removeDraft(record.draftId)}>
              删除
            </Button>
            <Button
              size="small"
              type="link"
              disabled={submitting}
              onClick={() => draftForm.resetFields([draftField(record.draftId)])}
            >
              取消
            </Button>
          </Space>
        ) : (
          <Space size={0}>
            <Button size="small" type="link" loading={isBusy(rowKey(record), "test")} onClick={() => testAccount(record)}>
              测试
            </Button>
            <Button size="small" type="link" loading={isBusy(rowKey(record), "run")} disabled={!record.enabled} onClick={() => runTasks(record)}>
              执行
            </Button>
            <Button size="small" type="link" onClick={() => openOverrides(record)}>
              配置
            </Button>
            <Popconfirm title="删除账号" description={`确认删除 ${record.name || record.uid}？`} onConfirm={() => removeAccount(record)}>
              <Button size="small" type="link" danger loading={isBusy(rowKey(record), "remove")}>
                删除
              </Button>
            </Popconfirm>
          </Space>
        ),
    },
  ];

  return (
    <Flex vertical gap={16}>
      <Flex justify="space-between" align="center" gap={12} wrap>
        <Typography.Title level={4} style={{ margin: 0 }}>
          设置
        </Typography.Title>
        <Flex align="center" gap={8} wrap>
          {saving ? (
            <Typography.Text type="secondary">保存中…</Typography.Text>
          ) : saveError ? (
            <Typography.Text type="danger">保存失败</Typography.Text>
          ) : dirtyKeys.length > 0 ? (
            <Tag color="warning">{dirtyKeys.length} 项未保存</Tag>
          ) : saved ? (
            <Typography.Text type="secondary">已保存</Typography.Text>
          ) : null}
          <Button disabled={dirtyKeys.length === 0} onClick={discard}>
            放弃
          </Button>
          <Button type="primary" loading={saving} disabled={dirtyKeys.length === 0} onClick={() => save(false)}>
            保存
          </Button>
        </Flex>
      </Flex>

      <Form form={form} layout="vertical" onValuesChange={syncDraft} onBlur={autosave}>
        <Flex vertical gap={16}>
      <Card title="任务触发" extra={<Typography.Text type="secondary">弹幕仅未开播房间；点赞仅开播房间；观看按顺序单线程进行</Typography.Text>} styles={{ body: { paddingTop: 0 } }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: 16 }}>
            {TASK_MODE_FIELDS.map((field) => (
              <ModeCard key={field.task} {...field} onChange={autosave} />
            ))}
          </div>

      </Card>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(360px, 1fr))", gap: 16 }}>
        <Card title="弹幕" styles={{ body: { paddingTop: 0 } }}>
                <SettingRow label="发送间隔" desc="同一房间两条之间">
                  <NumField name="danmaku_cd" min={0} unit="秒" />
                </SettingRow>
                <SettingRow
                  label={
                    <Space size={6}>
                      单轮条数
                      <Form.Item noStyle shouldUpdate={(prev: FormValues, cur: FormValues) => prev.danmaku_count !== cur.danmaku_count}>
                        {({ getFieldValue }) => (getFieldValue("danmaku_count") === 0 ? <Tag color="warning">已关闭</Tag> : null)}
                      </Form.Item>
                    </Space>
                  }
                  desc="每轮每房间发送数，0 为关闭"
                >
                  <NumField name="danmaku_count" min={0} unit="条" />
                </SettingRow>
                <SettingRow
                  label="每日上限"
                  desc="与面板上限取小，0 为关闭"
                >
                  <NumField name="danmaku_total" min={0} unit="条" />
                </SettingRow>
                <SettingRow label="弹幕内容" desc="文字与粉丝团表情随机取用">
                  <Form.Item
                    name="danmaku_pool"
                    hidden
                    dependencies={["danmaku_emote_range"]}
                    rules={[
                      {
                        validator: (_, value: string[]) =>
                          (value ?? []).some((s) => s.trim()) || toRange(form.getFieldValue("danmaku_emote_range")).length
                            ? Promise.resolve()
                            : Promise.reject(new Error("文字弹幕与粉丝团表情区间至少配置一项")),
                      },
                    ]}
                  >
                    <Input />
                  </Form.Item>
                  <Form.Item name="danmaku_emote_range" hidden />
                  <Form.Item
                    noStyle
                    shouldUpdate={(prev: FormValues, cur: FormValues) =>
                      prev.danmaku_pool !== cur.danmaku_pool || prev.danmaku_emote_range !== cur.danmaku_emote_range
                    }
                  >
                    {({ getFieldValue }) => {
                      const pool = (getFieldValue("danmaku_pool") as string[] | undefined) ?? [];
                      const range = toRange(getFieldValue("danmaku_emote_range"));
                      const summary = [
                        pool.length ? `文字 ${pool.length} 条` : "",
                        range.length ? `表情 第${range[0]}~${range[1]}个` : "",
                      ].filter(Boolean).join(" · ");
                      return (
                        <Button onClick={() => setPoolOpen(true)}>
                          {summary ? `${summary}，点击编辑` : "编辑弹幕内容"}
                        </Button>
                      );
                    }}
                  </Form.Item>
                </SettingRow>
        </Card>

        <Card title="点赞与观看" styles={{ body: { paddingTop: 0 } }}>
                <SettingRow label="启用点赞" desc="关闭后不点赞">
                  <Form.Item noStyle shouldUpdate={(prev: FormValues, cur: FormValues) => prev.like_cd !== cur.like_cd}>
                    {({ getFieldValue }) => (
                      <Flex align="center" gap={8}>
                        {getFieldValue("like_cd") === -1 ? <Tag color="warning">已关闭</Tag> : null}
                        <Switch
                          checked={getFieldValue("like_cd") !== -1}
                          onChange={(checked) => {
                            const current = Number(form.getFieldValue("like_cd"));
                            if (checked) {
                              form.setFieldValue("like_cd", likeCdBeforeOff >= 0 ? likeCdBeforeOff : 2);
                            } else {
                              if (current >= 0) setLikeCdBeforeOff(current);
                              form.setFieldValue("like_cd", -1);
                            }
                            syncDraft();
                          }}
                        />
                      </Flex>
                    )}
                  </Form.Item>
                </SettingRow>
                <SettingRow label="点赞轮数" desc="每天每房间上报的轮数">
                  <NumField name="like_rounds" min={1} unit="轮" />
                </SettingRow>
                <Form.Item noStyle shouldUpdate={(prev: FormValues, cur: FormValues) => prev.like_cd !== cur.like_cd}>
                  {({ getFieldValue }) => (
                    <SettingRow label="点赞间隔" desc={getFieldValue("like_cd") === -1 ? "启用点赞后可编辑" : "同一房间两轮之间"}>
                      <Form.Item name="like_cd" noStyle rules={[{ required: true, message: "请填写数值" }]}>
                        <InputNumber min={-1} addonAfter="秒" style={{ width: 160 }} disabled={getFieldValue("like_cd") === -1} />
                      </Form.Item>
                    </SettingRow>
                  )}
                </Form.Item>
                <SettingRow label="观看心跳间隔" desc="每包心跳的间隔">
                  <NumField name="watchinglive_cd" min={0} unit="秒" />
                </SettingRow>
        </Card>
      </div>

      <Card title="观看顺序" styles={{ body: { paddingTop: 0 } }}>
            <SettingRow label="开始时间" desc="每天到此开始，每个房间 150 分钟">
              <Form.Item
                name="watch_order_start"
                noStyle
                getValueProps={(value: string | undefined) => ({ value: value ? dayjs(value, "HH:mm") : null })}
                normalize={(value: Dayjs | null) => (value ? value.format("HH:mm") : "")}
              >
                <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} allowClear placeholder="留空不启用" style={{ width: 160 }} />
              </Form.Item>
            </SettingRow>
            <SettingRow label="观看房间" desc="按顺序观看，按开始时间算可排总数">
              <RoomPickField
                field="watch_order_rooms"
                text="房间"
                limit={watchOrderLimit}
                onPick={setPicker}
              />
            </SettingRow>
            <SettingRow label="自动补位" desc="空余位置按亲密度从高到低补满">
              <Form.Item name="watch_order_autofill" valuePropName="checked" noStyle>
                <Switch />
              </Form.Item>
            </SettingRow>
      </Card>

      <Card title="过滤与轮询" styles={{ body: { paddingTop: 0 } }}>
            <SettingRow label="今日亲密度阈值" desc="0 为不限制">
              <Form.Item noStyle shouldUpdate={(prev: FormValues, cur: FormValues) => prev.min_intimacy_threshold !== cur.min_intimacy_threshold}>
                {({ getFieldValue }) => (
                  <Flex align="center" gap={12}>
                    <Slider
                      min={0}
                      max={30}
                      value={Math.min(30, Math.max(0, Number(getFieldValue("min_intimacy_threshold")) || 0))}
                      onChange={(value) => {
                        form.setFieldValue("min_intimacy_threshold", value ?? 0);
                        syncDraft();
                      }}
                      style={{ width: 160, margin: "0" }}
                    />
                    <NumField name="min_intimacy_threshold" min={0} unit="点" />
                  </Flex>
                )}
              </Form.Item>
            </SettingRow>
            <SettingRow label="储满操作" desc="储值已满时仍执行的任务">
              <Space size={12}>
                <Form.Item name="storage_full_danmaku" valuePropName="checked" noStyle>
                  <Switch checkedChildren="弹幕" unCheckedChildren="弹幕" />
                </Form.Item>
                <Form.Item name="storage_full_like" valuePropName="checked" noStyle>
                  <Switch checkedChildren="点赞" unCheckedChildren="点赞" />
                </Form.Item>
                <Form.Item name="storage_full_watch" valuePropName="checked" noStyle>
                  <Switch checkedChildren="观看" unCheckedChildren="观看" />
                </Form.Item>
              </Space>
            </SettingRow>
            <SettingRow label="白名单" desc="非空时只做名单内">
              <RoomPickField field="whitelist" text="主播" onPick={setPicker} />
            </SettingRow>
            <SettingRow label="黑名单" desc="名单内主播一律跳过">
              <RoomPickField field="blacklist" text="主播" onPick={setPicker} />
            </SettingRow>
            <SettingRow label="轮询间隔" desc="最小 10 秒">
              <Form.Item noStyle shouldUpdate={(prev: FormValues, cur: FormValues) => prev.interval !== cur.interval}>
                {({ getFieldValue }) => (
                  <Flex align="center" gap={12}>
                    <Segmented
                      size="small"
                      options={[
                        { label: "60s", value: 60 },
                        { label: "120s", value: 120 },
                        { label: "300s", value: 300 },
                      ]}
                      value={getFieldValue("interval")}
                      onChange={(value) => {
                        form.setFieldValue("interval", value);
                        syncDraft();
                      }}
                    />
                    <NumField name="interval" min={10} unit="秒" />
                  </Flex>
                )}
              </Form.Item>
            </SettingRow>
      </Card>
        </Flex>
      </Form>

      <Card title="账号管理" styles={{ body: { paddingTop: 0 } }}>
        <Form form={draftForm} component={false}>
          <Flex vertical gap={12}>
            <Table<AccountRow>
              rowKey={rowKey}
              size="small"
              columns={accountColumns}
              dataSource={[...accounts, ...drafts]}
              components={TABLE_COMPONENTS}
              pagination={false}
              locale={{ emptyText: "暂无账号" }}
            />
            <Button type="dashed" block disabled={submitting} onClick={addDraft}>
              + 添加一行数据
            </Button>
            {drafts.length > 0 ? (
              <Flex gap={8}>
                <Button disabled={submitting} onClick={resetDrafts}>
                  重置
                </Button>
                <Button type="primary" loading={submitting} onClick={submitDrafts}>
                  提交
                </Button>
              </Flex>
            ) : null}
          </Flex>
        </Form>
      </Card>

      <Drawer
        title={overrideTarget ? `单独配置：${overrideTarget.name}` : "单独配置"}
        open={overrideTarget !== null}
        onClose={() => setOverrideTarget(null)}
        width={560}
        destroyOnHidden
        extra={
          <Popconfirm title="恢复跟随全局" description="清除该账号的全部单独配置？" onConfirm={clearOverrides}>
            <Button size="small" disabled={!overrideTarget || Object.keys(overrideTarget.overrides ?? {}).length === 0}>
              恢复默认
            </Button>
          </Popconfirm>
        }
      >
        <Flex vertical gap={12}>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            勾选后按账号值执行，未勾选的项跟随全局。触发模式、定时时刻与轮询间隔不支持按账号覆盖。
          </Typography.Text>
          <Form form={overrideForm} layout="vertical" onFinish={saveOverrides}>
            {OVERRIDE_NUMBERS.map((field) => (
              <OverrideNumberItem key={field.name} {...field} />
            ))}
            {OVERRIDE_LISTS.map((field) => (
              <OverrideListItem key={field.name} {...field} />
            ))}
            <Form.Item style={{ marginBottom: 0 }}>
              <Flex justify="flex-end" gap={8}>
                <Button onClick={() => setOverrideTarget(null)}>取消</Button>
                <Button type="primary" htmlType="submit">
                  保存
                </Button>
              </Flex>
            </Form.Item>
          </Form>
        </Flex>
      </Drawer>

      <RoomPickerModal
        open={picker !== null}
        title={
          picker === "watch_order_rooms"
            ? "选择观看房间"
            : picker === "whitelist"
              ? "选择白名单主播"
              : "选择黑名单主播"
        }
        rooms={rooms}
        mode={picker === "watch_order_rooms" ? "room" : "anchor"}
        limit={picker === "watch_order_rooms" ? watchOrderLimit : null}
        value={picker ? ((form.getFieldValue(picker) as number[] | undefined) ?? []) : []}
        onCancel={() => setPicker(null)}
        onOk={applyPicker}
      />
      <DanmakuContentModal
        open={poolOpen}
        pool={form.getFieldValue("danmaku_pool") ?? []}
        emoteRange={form.getFieldValue("danmaku_emote_range") ?? []}
        onCancel={() => setPoolOpen(false)}
        onOk={applyPool}
      />
    </Flex>
  );
}
