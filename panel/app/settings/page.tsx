// panel/app/settings/page.tsx
"use client";

import { api } from "@/lib/api";
import { applyLocalToken } from "@/lib/connection";
import type { Account, AccountMedals, Room, Settings, TaskMode } from "@/lib/types";
import { CARD_STYLES, CardTitle } from "../card";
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
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CloseOutlined,
  ControlOutlined,
  LikeOutlined,
  MessageOutlined,
  PlayCircleOutlined,
  PlusOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import dayjs, { type Dayjs } from "dayjs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ColumnsType } from "antd/es/table";

type ListField = "whitelist" | "blacklist";
type TimesField = "danmaku_times" | "like_times";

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

// 设置页所有短值输入控件统一宽度，数值、时刻与区间输入彼此对齐且不至于过宽
const FIELD_WIDTH = 120;

// 按开始时刻估算到 24:00 能排几个房间，未设置开始时刻时返回 null 表示不限制
function watchOrderCapacity(start: string | undefined): number | null {
  if (!start || !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) return null;
  const minutes = Number(start.slice(0, 2)) * 60 + Number(start.slice(3));
  return Math.max(Math.floor((1440 - minutes) / WATCH_ORDER_MINUTES), 0);
}

// 牌子满级后不再接任务，与后端 MEDAL_MAX_LEVEL 一致
const MEDAL_MAX_LEVEL = 120;

// 自动补位预估用的过滤条件，阈值与名单允许按账号覆盖，储满是否观看只走全局
type AutofillPolicy = {
  limit: number;
  threshold: number;
  whitelist: number[];
  blacklist: number[];
  storageFullWatch: boolean;
};

// 与后端排定观看顺序同一规则：已选房间排在前面，空余位置由今日未看完的待做房间按亲密度从高到低补上
function watchAutofillPreview(
  picked: number[],
  medals: AccountMedals[],
  accounts: Account[],
  policy: AutofillPolicy,
): { account: string; rooms: Room[] }[] {
  const groups: { account: string; rooms: Room[] }[] = [];
  for (const item of medals) {
    const overrides = accounts.find((account) => account.name === item.account)?.overrides ?? {};
    const threshold = overrides.min_intimacy_threshold ?? policy.threshold;
    const whitelist = overrides.whitelist ?? policy.whitelist;
    const blacklist = overrides.blacklist ?? policy.blacklist;
    // 已选房间里今日已看完的不再排，与后端排定时跳过的规则一致
    const chosen = item.rooms.filter((room) => picked.includes(room.room_id) && !room.watch_done);
    const slots = policy.limit - chosen.length;
    if (slots <= 0) continue;
    const chosenIds = new Set(chosen.map((room) => room.room_id));
    const extras = item.rooms
      .filter(
        (room) =>
          !chosenIds.has(room.room_id) &&
          room.medal_level < MEDAL_MAX_LEVEL &&
          room.is_lighted &&
          !(threshold > 0 && room.today_feed >= threshold) &&
          !(whitelist.length > 0 && !whitelist.includes(room.anchor_id)) &&
          !blacklist.includes(room.anchor_id) &&
          !room.watch_done &&
          (!room.reach_free_limit || policy.storageFullWatch),
      )
      .sort((a, b) => b.intimacy - a.intimacy)
      .slice(0, slots);
    if (extras.length) groups.push({ account: item.account, rooms: extras });
  }
  return groups;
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
// 观看没有定时模式，自动为到达开始时间按顺序观看一轮，没有每轮轮询
const WATCH_MODE_OPTIONS = TASK_MODE_OPTIONS.filter((option) => option.value !== "scheduled");
// 执行模式说明随模式联动，悬停标签时展示
const MODE_DESC: Record<TaskMode, string> = {
  manual: "仅任务面板手动执行",
  auto: "每轮轮询自动执行",
  scheduled: "每天按时刻自动执行",
};
const WATCH_AUTO_DESC = "到达开始时间按顺序观看一轮";
// 弹幕自动模式每轮都触发，轮回发送让同一房间的两条之间隔着其他房间
const DANMAKU_AUTO_DESC = "每轮轮询自动执行，多房间轮回发送";
// 观看与弹幕的自动模式各有一句专属说明，其余取通用说明
const AUTO_DESC: Partial<Record<TaskKey, string>> = {
  watch: WATCH_AUTO_DESC,
  danmaku: DANMAKU_AUTO_DESC,
};

// 与后端 ACCOUNT_OVERRIDE_FIELDS 保持一致，模式、时刻与 interval 只走全局
const OVERRIDE_NUMBERS: OverrideField[] = [
  { name: "like_cd", label: "点赞间隔", min: 0, unit: "秒", help: "同一房间两轮点赞之间的间隔" },
  { name: "like_rounds", label: "点赞轮数", min: 1, unit: "轮", help: "每个房间每天上报的轮数" },
  { name: "danmaku_cd", label: "弹幕发送间隔", min: 0, unit: "秒" },
  { name: "danmaku_count", label: "单轮弹幕条数", min: 1, unit: "条", help: "每轮每个房间发送的条数" },
  { name: "min_intimacy_threshold", label: "今日亲密度阈值", min: 0, unit: "点", help: "0 表示不限制" },
];
const OVERRIDE_LISTS: { name: ListField; label: string }[] = [
  { name: "whitelist", label: "白名单" },
  { name: "blacklist", label: "黑名单" },
];

// 三个名单字段共用编辑弹窗的标题、单位与提示
const LIST_EDIT_META: Record<PickerField, { title: string; unit: string; search: string; empty: string }> = {
  watch_order_rooms: { title: "编辑观看房间", unit: "个房间", search: "搜索主播昵称或房间号后添加", empty: "尚未选择，搜索后添加房间" },
  whitelist: { title: "编辑白名单", unit: "个主播", search: "搜索主播昵称或 UID 后添加", empty: "尚未选择，搜索后添加主播" },
  blacklist: { title: "编辑黑名单", unit: "个主播", search: "搜索主播昵称或 UID 后添加", empty: "尚未选择，搜索后添加主播" },
};

const FIELD_LABELS: Record<string, string> = {
  like_rounds: "点赞轮数",
  danmaku_mode: "弹幕模式",
  like_mode: "点赞模式",
  watch_mode: "观看模式",
  danmaku_times: "弹幕时刻",
  like_times: "点赞时刻",
  like_cd: "点赞间隔",
  danmaku_cd: "弹幕间隔",
  danmaku_count: "单轮弹幕",
  danmaku_pool: "弹幕内容",
  danmaku_emote_range: "粉丝团表情",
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

// 设置行：左标签与短说明（完整口径收进提示），右控件，分隔线收尾
function SettingRow({
  label,
  desc,
  tip,
  children,
}: {
  label: React.ReactNode;
  desc?: React.ReactNode;
  tip?: string;
  children: React.ReactNode;
}) {
  const descNode = desc ? (
    <div style={{ fontSize: 12, lineHeight: "16px", color: "var(--ant-color-text-tertiary)" }}>{desc}</div>
  ) : null;
  return (
    <Flex align="center" justify="space-between" gap={12} className="setting-row" style={{ padding: "7px 0" }}>
      <div style={{ flex: "0 0 auto", minWidth: 110 }}>
        <div style={{ fontSize: 14, lineHeight: "22px" }}>{label}</div>
        {tip ? <Tooltip title={tip}>{descNode}</Tooltip> : descNode}
      </div>
      <Flex align="center" justify="flex-end" gap={8} wrap style={{ flex: 1, minWidth: 0 }}>
        {children}
      </Flex>
    </Flex>
  );
}

// 执行模式与执行时刻两行，定时模式下展开时刻标签编辑
function TaskTriggerRows({ task, onChange }: { task: TaskKey; onChange: () => void }) {
  const form = Form.useFormInstance();
  const mode = (Form.useWatch(`${task}_mode`) as TaskMode | undefined) ?? "manual";
  const times = (Form.useWatch(`${task}_times`) as string[] | undefined) ?? [];
  const setTimes = (next: string[]) => {
    form.setFieldValue(`${task}_times`, [...new Set(next)].sort());
    onChange();
  };
  // 各模式的说明：自动模式按任务类型取专属说明，其余取通用说明
  const descOf = (value: TaskMode) => (value === "auto" ? (AUTO_DESC[task] ?? MODE_DESC.auto) : MODE_DESC[value]);
  // 当前模式的说明固定显示在左侧
  const modeDesc = descOf(mode);
  // 三个选项各自悬停提示所属模式的说明
  const modeOptions = (task === "watch" ? WATCH_MODE_OPTIONS : TASK_MODE_OPTIONS).map((option) => ({
    ...option,
    label: (
      <Tooltip title={descOf(option.value)}>
        <span style={{ display: "block" }}>{option.label}</span>
      </Tooltip>
    ),
  }));
  return (
    <>
      <SettingRow label="执行模式" desc={modeDesc}>
        <Form.Item name={`${task}_mode`} noStyle>
          <Segmented size="small" options={modeOptions} />
        </Form.Item>
      </SettingRow>
      {mode === "scheduled" ? (
        <SettingRow label="执行时刻" desc="每天到点执行" tip="定时模式下，每天按这些时刻自动执行，可添加多个">
          <Form.Item
            name={`${task}_times`}
            hidden
            rules={[{ validator: (_, value: string[]) => (value ?? []).length > 0 ? Promise.resolve() : Promise.reject(new Error("定时模式至少选择一个时刻")) }]}
          >
            <Input />
          </Form.Item>
          <Flex align="center" gap={4} wrap justify="flex-end">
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
              placeholder="添加"
              onChange={(value: Dayjs | null) => value && setTimes([...times, value.format("HH:mm")])}
              style={{ width: FIELD_WIDTH }}
            />
          </Flex>
        </SettingRow>
      ) : null}
    </>
  );
}

// 名单编辑弹窗：观看房间 / 白名单 / 黑名单共用，搜索添加、已选列表可调顺序，确定时按当前顺序回写表单字段
function RoomPickerModal({
  open,
  field,
  rooms,
  value,
  limit,
  watchStart,
  medals,
  accounts,
  policy,
  onCancel,
  onOk,
}: {
  open: boolean;
  field: PickerField | null;
  rooms: PickedRoom[];
  value: number[];
  // 最多可选数量，观看顺序按开始时刻到 24:00 的可排数限制，null 为不限制
  limit: number | null;
  watchStart: string;
  // 各账号已缓存的房间与账号级覆盖，用于估算观看房间的自动补位
  medals: AccountMedals[];
  accounts: Account[];
  // 自动补位的过滤条件与可排总数，观看顺序未启用或关闭补位时为 null 不估算
  policy: AutofillPolicy | null;
  onCancel: () => void;
  onOk: (ids: number[]) => void;
}) {
  const meta = LIST_EDIT_META[field ?? "whitelist"];
  const mode = field === "watch_order_rooms" ? "room" : "anchor";
  const keyOf = (room: PickedRoom) => (mode === "room" ? room.room_id : room.anchor_id);
  const [picked, setPicked] = useState<number[]>([]);
  useEffect(() => {
    if (open) setPicked(value);
  }, [open, value]);
  const label = new Map(rooms.map((room) => [keyOf(room), room]));
  const full = limit !== null && picked.length >= limit;
  // 补位随弹窗内已选房间实时变化，已选越多空位越少；每个账号各自排队，序号接在已选房间之后
  const autofill = useMemo(
    () => (field === "watch_order_rooms" && policy ? watchAutofillPreview(picked, medals, accounts, policy) : []),
    [field, policy, picked, medals, accounts],
  );
  const autofillRows = autofill.flatMap((group) =>
    group.rooms.map((room, index) => ({ account: group.account, room, order: picked.length + index + 1 })),
  );
  const move = (index: number, delta: number) =>
    setPicked((prev) => {
      const next = [...prev];
      [next[index], next[index + delta]] = [next[index + delta], next[index]];
      return next;
    });
  const hint =
    field === "watch_order_rooms"
      ? "按选择顺序观看，每个房间固定 150 分钟" +
        (watchStart
          ? `；${watchStart} 开始${limit !== null ? `，到 24:00 最多可排 ${limit} 个` : ""}`
          : "；未设置开始时间，观看顺序不启用")
      : field === "whitelist"
        ? "白名单非空时，仅处理名单内的主播"
        : "黑名单内的主播一律跳过";
  return (
    <Modal open={open} title={meta.title} onCancel={onCancel} onOk={() => onOk(picked)} okText="确定" cancelText="取消" width={520}>
      <Flex vertical gap={12} style={{ paddingTop: 8 }}>
        <Flex justify="space-between" align="center">
          <Typography.Text strong>已选</Typography.Text>
          <Typography.Text type={full ? "warning" : "secondary"}>
            {limit !== null ? `${picked.length} / ${limit}` : `${picked.length} ${meta.unit}`}
          </Typography.Text>
        </Flex>
        <Select
          showSearch
          value={null}
          disabled={full}
          placeholder={full ? "已达数量上限" : meta.search}
          optionFilterProp="label"
          options={rooms
            .filter((room) => !picked.includes(keyOf(room)))
            .map((room) => ({ value: keyOf(room), label: `${room.nick || "未知"} · ${room.room_id}` }))}
          onChange={(key: number | null) => key != null && setPicked((prev) => [...prev, key])}
          style={{ width: "100%" }}
        />
        <div style={{ maxHeight: 280, overflowY: "auto", border: "1px solid var(--ant-color-split)", borderRadius: 8 }}>
          {picked.length === 0 && autofillRows.length === 0 ? (
            <div style={{ padding: 24, textAlign: "center", color: "var(--ant-color-text-tertiary)" }}>{meta.empty}</div>
          ) : (
            <>
              {picked.map((key, index) => (
                <Flex key={key} align="center" gap={4} style={{ padding: "8px 12px", borderBottom: index === picked.length - 1 && autofillRows.length === 0 ? "none" : "1px solid var(--ant-color-split)" }}>
                  <Typography.Text type="secondary" style={{ width: 24 }}>{index + 1}</Typography.Text>
                  <Typography.Text style={{ flex: 1 }}>
                    {label.get(key)?.nick || "未知"}
                    <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                      {mode === "room" ? `房间 ${key}` : `UID ${key}`}
                    </Typography.Text>
                  </Typography.Text>
                  <Button size="small" type="text" icon={<ArrowUpOutlined />} disabled={index === 0} onClick={() => move(index, -1)} />
                  <Button size="small" type="text" icon={<ArrowDownOutlined />} disabled={index === picked.length - 1} onClick={() => move(index, 1)} />
                  <Button size="small" type="text" danger icon={<CloseOutlined />} onClick={() => setPicked((prev) => prev.filter((k) => k !== key))} />
                </Flex>
              ))}
              {autofillRows.length > 0 && (
                <div style={{ padding: "6px 12px", borderBottom: "1px solid var(--ant-color-split)", background: "var(--ant-color-fill-quaternary)", fontSize: 12, color: "var(--ant-color-text-secondary)" }}>
                  自动补位（预估）：已选房间排完后，空位按亲密度从高到低补满，以下房间不可调整
                </div>
              )}
              {autofillRows.map(({ account, room, order }, index) => (
                <div key={room.room_id}>
                  {autofill.length > 1 && (index === 0 || autofillRows[index - 1].account !== account) && (
                    <div style={{ padding: "6px 12px 0", fontSize: 12, color: "var(--ant-color-text-secondary)" }}>账号 {account}</div>
                  )}
                  <Flex align="center" gap={4} style={{ padding: "8px 12px", borderBottom: index === autofillRows.length - 1 ? "none" : "1px solid var(--ant-color-split)" }}>
                    <Typography.Text type="secondary" style={{ width: 24 }}>{order}</Typography.Text>
                    <Typography.Text type="secondary" style={{ flex: 1 }}>
                      {room.nick || "未知"}
                      <Typography.Text type="secondary" style={{ marginLeft: 8 }}>房间 {room.room_id}</Typography.Text>
                    </Typography.Text>
                  </Flex>
                </div>
              ))}
            </>
          )}
        </div>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{hint}</Typography.Text>
      </Flex>
    </Modal>
  );
}

// 名单行统一为「摘要 + 编辑」，点开共用编辑弹窗；字段本身用隐藏输入注册进表单
function ListSummaryField({
  field,
  unit,
  empty,
  onEdit,
}: {
  field: PickerField;
  unit: string;
  empty: string;
  onEdit: (field: PickerField) => void;
}) {
  const value = Form.useWatch(field) as number[] | undefined;
  const count = value?.length ?? 0;
  return (
    <>
      <Form.Item name={field} hidden />
      <Flex align="center" gap={8}>
        <Typography.Text type="secondary" style={{ whiteSpace: "nowrap" }}>
          {count > 0 ? `${count} ${unit}` : empty}
        </Typography.Text>
        <Button size="small" onClick={() => onEdit(field)}>编辑</Button>
      </Flex>
    </>
  );
}

// 访问控制行只展示摘要，令牌与来源在弹窗里编辑；字段本身用隐藏输入注册进表单以参与变更检测
function AccessSummaryField({ onEdit }: { onEdit: () => void }) {
  const token = Form.useWatch("access_token") as string | undefined;
  const origins = Form.useWatch("allow_origins") as string[] | undefined;
  const count = origins?.length ?? 0;
  return (
    <>
      <Form.Item name="access_token" hidden />
      <Form.Item name="allow_origins" hidden />
      <Typography.Text type="secondary" style={{ whiteSpace: "nowrap" }}>
        {token ? "令牌已启用" : "未启用令牌"} · {count > 0 ? `${count} 个来源` : "仅同源"}
      </Typography.Text>
      <Button size="small" onClick={onEdit}>配置</Button>
    </>
  );
}

// 访问控制在弹窗里编辑：令牌与允许来源均为服务端级配置，确定时校验来源格式后回写表单
function AccessControlModal({
  open,
  token,
  origins,
  onCancel,
  onOk,
}: {
  open: boolean;
  token: string;
  origins: string[];
  onCancel: () => void;
  onOk: (token: string, origins: string[]) => void;
}) {
  const { message } = App.useApp();
  const [tokenDraft, setTokenDraft] = useState("");
  const [originDraft, setOriginDraft] = useState<string[]>([]);
  useEffect(() => {
    if (open) {
      setTokenDraft(token);
      setOriginDraft(origins);
    }
  }, [open, token, origins]);
  const submit = () => {
    const cleaned = [...new Set(originDraft.map((s) => s.trim()).filter(Boolean))];
    if (!cleaned.every((origin) => /^https?:\/\//.test(origin))) {
      message.error("允许来源需以 http:// 或 https:// 开头");
      return;
    }
    onOk(tokenDraft.trim(), cleaned);
  };
  return (
    <Modal open={open} title="访问控制" onCancel={onCancel} onOk={submit} okText="确定" cancelText="取消" width={520}>
      <Flex vertical gap={12} style={{ paddingTop: 8 }}>
        <div>
          <Typography.Text strong>访问令牌</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
            设置后所有接口都需携带该令牌，面板连接时填写一致的内容；修改后本面板自动同步，其他设备需重新填写。留空不启用鉴权
          </Typography.Paragraph>
          <Input.Password value={tokenDraft} onChange={(e) => setTokenDraft(e.target.value)} placeholder="留空不启用" autoComplete="new-password" style={{ width: FIELD_WIDTH }} />
        </div>
        <div>
          <Typography.Text strong>允许来源</Typography.Text>
          <Typography.Paragraph type="secondary" style={{ fontSize: 12, marginBottom: 8 }}>
            面板与服务端不在同一地址时，把面板的完整来源（协议+域名+端口）填入，每项按回车添加；留空表示只允许同源访问
          </Typography.Paragraph>
          <Select
            mode="tags"
            open={false}
            style={{ width: "100%" }}
            placeholder="https://your-panel.vercel.app"
            tokenSeparators={[",", " "]}
            value={originDraft}
            onChange={setOriginDraft}
          />
        </div>
      </Flex>
    </Modal>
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

// 单位后缀与数值输入组合成定宽控件，宽度必须落在组合容器上，否则后缀会额外撑宽导致与其它输入不齐
function NumField({ name, min, unit }: { name: keyof Settings; min: number; unit?: string }) {
  return (
    <Space.Compact style={{ width: FIELD_WIDTH }}>
      <Form.Item name={name} noStyle rules={[{ required: true, message: "请填写数值" }]}>
        <InputNumber min={min} style={{ flex: 1, minWidth: 0 }} />
      </Form.Item>
      {unit ? <Space.Addon>{unit}</Space.Addon> : null}
    </Space.Compact>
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
      <InputNumber min={1} precision={0} value={value?.[0] ?? null} onChange={(item) => update(0, item)} placeholder="起" style={{ width: FIELD_WIDTH }} />
      <span>~</span>
      <InputNumber min={1} precision={0} value={value?.[1] ?? null} onChange={(item) => update(1, item)} placeholder="止" style={{ width: FIELD_WIDTH }} />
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
        <Space.Compact style={{ width: FIELD_WIDTH }}>
          <InputNumber
            value={value}
            min={min}
            style={{ flex: 1, minWidth: 0 }}
            disabled={!own}
            onChange={(v) => formInstance.setFieldValue(name, typeof v === "number" ? v : min)}
          />
          {unit ? <Space.Addon>{unit}</Space.Addon> : null}
        </Space.Compact>
      </Tooltip>
    </OverrideItem>
  );
}

// 名单项与设置页共用选择器弹窗，右侧只展示数量与编辑入口，未勾选时回显全局值
function OverrideListItem({ name, label, onEdit }: { name: ListField; label: string; onEdit: (name: ListField) => void }) {
  const formInstance = Form.useFormInstance();
  const own = Form.useWatch(`${name}_own`) as boolean | undefined;
  const value = Form.useWatch(name) as number[] | undefined;
  const count = value?.length ?? 0;
  return (
    <OverrideItem label={label} own={!!own} setOwn={(v) => formInstance.setFieldValue(`${name}_own`, v)}>
      <Flex align="center" gap={8}>
        <Typography.Text type={own ? undefined : "secondary"} style={{ whiteSpace: "nowrap" }}>
          {count > 0 ? `${count} 个主播` : "空 = 不启用"}
        </Typography.Text>
        <Button size="small" disabled={!own} onClick={() => onEdit(name)}>
          编辑
        </Button>
      </Flex>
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
          <Input.Password placeholder="请输入 access_key" autoComplete="off" onPressEnter={onPressEnter} style={{ width: FIELD_WIDTH }} />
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
  // 单独配置抽屉里的名单编辑复用设置页的选择器弹窗，单独记当前编辑的名单字段
  const [overridePicker, setOverridePicker] = useState<ListField | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<FormValues | null>(null);
  const [customInterval, setCustomInterval] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [rooms, setRooms] = useState<PickedRoom[]>([]);
  // 各账号的房间按账号保留，供观看房间的自动补位按账号估算
  const [medals, setMedals] = useState<AccountMedals[]>([]);
  const [picker, setPicker] = useState<PickerField | null>(null);
  const [poolOpen, setPoolOpen] = useState(false);
  const [accessOpen, setAccessOpen] = useState(false);
  const watchOrderStart = Form.useWatch("watch_order_start", form) as string | undefined;
  const watchOrderAutofill = Form.useWatch("watch_order_autofill", form) as boolean | undefined;
  // 可排总数按开始时刻到 24:00 估算；未填开始时间或关闭补位时不限制
  const watchOrderLimit =
    watchOrderAutofill !== false ? watchOrderCapacity(watchOrderStart) : null;
  const minIntimacyThreshold = Form.useWatch("min_intimacy_threshold", form) as number | undefined;
  const whitelist = Form.useWatch("whitelist", form) as number[] | undefined;
  const blacklist = Form.useWatch("blacklist", form) as number[] | undefined;
  const storageFullWatch = Form.useWatch("storage_full_watch", form) as boolean | undefined;
  // 自动补位只在这些条件下估算，关闭补位或未设开始时间时为 null
  const autofillPolicy = useMemo<AutofillPolicy | null>(
    () =>
      watchOrderLimit === null
        ? null
        : {
            limit: watchOrderLimit,
            threshold: minIntimacyThreshold ?? 0,
            whitelist: whitelist ?? [],
            blacklist: blacklist ?? [],
            storageFullWatch: storageFullWatch ?? false,
          },
    [watchOrderLimit, minIntimacyThreshold, whitelist, blacklist, storageFullWatch],
  );

  const load = useCallback(async () => {
    const [data, accountList, medals] = await Promise.all([
      api<Settings>("/api/settings"),
      api<Account[]>("/api/accounts"),
      api<AccountMedals[]>("/api/medals").catch(() => []),
    ]);
    // 选择器用到的房间来自各账号已缓存的粉丝牌，按房间号去重
    setMedals(medals);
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
      // 服务端归一化后的令牌需同步到本地连接，否则下一次请求会因旧令牌被登出
      applyLocalToken(result.access_token);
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

  // 访问控制弹窗确定后回写两个字段并触发自动保存
  const applyAccess = (token: string, origins: string[]) => {
    form.setFieldValue("access_token", token);
    form.setFieldValue("allow_origins", origins);
    syncDraft();
    setAccessOpen(false);
  };

  const discard = () => {
    if (!saved) return;
    const values = toFormValues(saved);
    form.setFieldsValue(values);
    setDraft(values);
    setSaveError(false);
    setCustomInterval(false);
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
    setOverridePicker(null);
    setOverrideTarget(account);
    const values: Record<string, number | boolean | number[]> = {};
    const overrides = account.overrides ?? {};
    for (const field of OVERRIDE_NUMBERS) {
      values[`${field.name}_own`] = field.name in overrides;
      values[field.name] = Number(overrides[field.name] ?? saved[field.name]);
    }
    for (const field of OVERRIDE_LISTS) {
      values[`${field.name}_own`] = field.name in overrides;
      values[field.name] = [...((overrides[field.name] ?? saved[field.name]) as number[])];
    }
    overrideForm.setFieldsValue(values);
  };

  const closeOverrides = () => {
    setOverrideTarget(null);
    setOverridePicker(null);
  };

  const saveOverrides = async () => {
    if (!overrideTarget) return;
    // 抽屉里的控件不经 Form.Item 注册，validateFields 只返回已注册字段会拿到空对象，需直接读整份表单存储
    const values = overrideForm.getFieldsValue(true) as Record<string, number | boolean | number[]>;
    const overrides: Record<string, unknown> = {};
    for (const field of OVERRIDE_NUMBERS) {
      if (values[`${field.name}_own`]) overrides[field.name] = values[field.name];
    }
    for (const field of OVERRIDE_LISTS) {
      if (values[`${field.name}_own`]) overrides[field.name] = values[field.name];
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
                {record.uid || "-"}
              </Typography.Text>
            </Flex>
          </Flex>
        ),
    },
    {
      title: "access_key",
      dataIndex: "access_key",
      width: 160,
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
      <Flex justify="flex-end" align="center" gap={8} wrap>
        {saving ? (
          <Typography.Text type="secondary">保存中…</Typography.Text>
        ) : saveError ? (
          <Typography.Text type="danger">保存失败</Typography.Text>
        ) : dirtyKeys.length > 0 ? (
          <Tag color="warning">{dirtyKeys.length} 项未保存</Tag>
        ) : saved ? (
          <Tag color="success">已保存</Tag>
        ) : null}
        <Button disabled={dirtyKeys.length === 0} onClick={discard}>
          放弃更改
        </Button>
        <Button type="primary" loading={saving} disabled={dirtyKeys.length === 0} onClick={() => save(false)}>
          保存更改
        </Button>
      </Flex>

      <Form form={form} layout="vertical" onValuesChange={syncDraft} onBlur={autosave}>
      <div className="settings-grid">
        <Card title={<CardTitle icon={<MessageOutlined />}>弹幕任务</CardTitle>} extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>仅未开播房间</Typography.Text>} styles={CARD_STYLES}>
          <TaskTriggerRows task="danmaku" onChange={autosave} />
                <SettingRow label="发送间隔" desc="同一房间两条之间">
                  <NumField name="danmaku_cd" min={0} unit="秒" />
                </SettingRow>
                <SettingRow label="单轮条数" desc="每轮每房间发送" tip="每轮每个房间发送的条数，每房间每天最多发 10 条">
                  <NumField name="danmaku_count" min={1} unit="条" />
                </SettingRow>
                <SettingRow label="弹幕内容" desc="文字与表情随机" tip="从文字弹幕与粉丝团表情中随机取用一条">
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
                        range.length ? `表情 ${range[0]}–${range[1]}` : "",
                      ].filter(Boolean).join(" · ");
                      return (
                        <Flex align="center" gap={8}>
                          <Typography.Text type="secondary" style={{ whiteSpace: "nowrap" }}>{summary || "未设置"}</Typography.Text>
                          <Button size="small" onClick={() => setPoolOpen(true)}>编辑</Button>
                        </Flex>
                      );
                    }}
                  </Form.Item>
                </SettingRow>
        </Card>

        <Card title={<CardTitle icon={<LikeOutlined />}>点赞任务</CardTitle>} extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>仅开播房间</Typography.Text>} styles={CARD_STYLES}>
          <TaskTriggerRows task="like" onChange={autosave} />
          <SettingRow label="点赞轮数" desc="每轮 300 次点赞" tip="每个房间每天上报的轮数，每轮固定 300 次点赞">
            <NumField name="like_rounds" min={1} unit="轮" />
          </SettingRow>
          <SettingRow label="点赞间隔" desc="同一房间两轮之间">
            <NumField name="like_cd" min={0} unit="秒" />
          </SettingRow>
        </Card>

        <Card title={<CardTitle icon={<PlayCircleOutlined />}>观看任务</CardTitle>} extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>单线程顺序观看</Typography.Text>} styles={CARD_STYLES}>
          <TaskTriggerRows task="watch" onChange={autosave} />
          <SettingRow label="开始时间" desc="留空不启用顺序" tip="执行模式为自动时，每天从该时刻开始按顺序观看一轮；留空则不启用">
            <Form.Item
              name="watch_order_start"
              noStyle
              getValueProps={(value: string | undefined) => ({ value: value ? dayjs(value, "HH:mm") : null })}
              normalize={(value: Dayjs | null) => (value ? value.format("HH:mm") : "")}
            >
              <TimePicker format="HH:mm" minuteStep={5} needConfirm={false} allowClear placeholder="留空不启用" style={{ width: FIELD_WIDTH }} />
            </Form.Item>
          </SettingRow>
          <SettingRow label="自动补位" desc="按亲密度补满空位">
            <Form.Item name="watch_order_autofill" valuePropName="checked" noStyle>
              <Switch />
            </Form.Item>
          </SettingRow>
          <SettingRow label="观看房间" desc="每房间 150 分钟" tip="按列表顺序观看，可排数量受开始时间限制">
            <ListSummaryField field="watch_order_rooms" unit="个房间" empty="未设置" onEdit={setPicker} />
          </SettingRow>
        </Card>

        <div className="settings-grid-bottom">
          <Card title={<CardTitle icon={<ControlOutlined />}>全局策略</CardTitle>} extra={<Typography.Text type="secondary" style={{ fontSize: 12 }}>对所有账号生效</Typography.Text>} styles={CARD_STYLES}>
            <SettingRow label="亲密度阈值" desc="达标跳过，0 不限" tip="今日亲密度达到该值的牌子跳过任务，0 为不限制">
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
                      style={{ width: 100, margin: "0" }}
                    />
                    <NumField name="min_intimacy_threshold" min={0} unit="点" />
                  </Flex>
                )}
              </Form.Item>
            </SettingRow>
            <SettingRow label="储满仍执行" desc="储满后仍执行的任务" tip="今日免费亲密度储满后，仍执行开启的任务类型">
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
            <SettingRow label="白名单" desc="非空时仅处理名单内">
              <ListSummaryField field="whitelist" unit="个主播" empty="未设置，处理全部" onEdit={setPicker} />
            </SettingRow>
            <SettingRow label="黑名单" desc="名单内一律跳过">
              <ListSummaryField field="blacklist" unit="个主播" empty="未设置" onEdit={setPicker} />
            </SettingRow>
            <SettingRow label="轮询间隔" desc="主循环检查间隔" tip="主循环检查自动与定时任务的间隔，最小 10 秒">
              <Form.Item noStyle shouldUpdate={(prev: FormValues, cur: FormValues) => prev.interval !== cur.interval}>
                {({ getFieldValue }) => {
                  const value = Number(getFieldValue("interval"));
                  const isPreset = [60, 120, 300].includes(value);
                  const showCustom = customInterval || !isPreset;
                  return (
                    <Flex align="center" gap={8} wrap justify="flex-end">
                      <Segmented
                        size="small"
                        value={showCustom ? "custom" : value}
                        options={[
                          { value: 60, label: "60 秒" },
                          { value: 120, label: "120 秒" },
                          { value: 300, label: "300 秒" },
                          { value: "custom", label: "自定义" },
                        ]}
                        onChange={(next) => {
                          if (next === "custom") {
                            setCustomInterval(true);
                          } else {
                            setCustomInterval(false);
                            form.setFieldValue("interval", Number(next));
                            syncDraft();
                          }
                        }}
                      />
                      {showCustom ? <NumField name="interval" min={10} unit="秒" /> : null}
                    </Flex>
                  );
                }}
              </Form.Item>
            </SettingRow>
            <SettingRow label="访问控制" desc="对本服务端生效" tip="访问令牌开启后所有接口需鉴权；允许来源用于面板与服务端分离部署时的跨域访问">
              <AccessSummaryField onEdit={() => setAccessOpen(true)} />
            </SettingRow>
          </Card>
          <Card
            title={<CardTitle icon={<TeamOutlined />}>账号管理</CardTitle>}
            extra={<Button size="small" icon={<PlusOutlined />} disabled={submitting} onClick={addDraft}>添加账号</Button>}
            styles={{ header: { padding: "8px 20px", minHeight: 44 }, body: { padding: 0 } }}
          >
            <Form form={draftForm} component={false}>
              <Table<AccountRow>
                rowKey={rowKey}
                size="small"
                columns={accountColumns}
                dataSource={[...accounts, ...drafts]}
                components={TABLE_COMPONENTS}
                pagination={false}
                locale={{ emptyText: "暂无账号" }}
              />
            </Form>
            {drafts.length > 0 ? (
              <Flex gap={8} style={{ padding: "12px 20px", borderTop: "1px solid var(--ant-color-split)" }}>
                <Button size="small" disabled={submitting} onClick={resetDrafts}>
                  重置
                </Button>
                <Button size="small" type="primary" loading={submitting} onClick={submitDrafts}>
                  提交
                </Button>
              </Flex>
            ) : null}
            <div className="table-note">每个账号独立执行任务。执行模式、执行时刻与轮询间隔始终走全局，其余参数可通过「配置」按账号覆盖。</div>
          </Card>
      </div>
      </div>
      </Form>

      <Drawer
        title={overrideTarget ? `单独配置：${overrideTarget.name}` : "单独配置"}
        open={overrideTarget !== null}
        onClose={closeOverrides}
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
            勾选后按账号值执行，未勾选的项跟随全局。执行模式、定时时刻与轮询间隔不支持按账号覆盖。
          </Typography.Text>
          <Form form={overrideForm} layout="vertical" onFinish={saveOverrides}>
            {OVERRIDE_NUMBERS.map((field) => (
              <OverrideNumberItem key={field.name} {...field} />
            ))}
            {OVERRIDE_LISTS.map((field) => (
              <OverrideListItem key={field.name} {...field} onEdit={setOverridePicker} />
            ))}
            <Form.Item style={{ marginBottom: 0 }}>
              <Flex justify="flex-end" gap={8}>
                <Button onClick={closeOverrides}>取消</Button>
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
        field={picker}
        rooms={rooms}
        limit={picker === "watch_order_rooms" ? watchOrderLimit : null}
        watchStart={(form.getFieldValue("watch_order_start") as string | undefined) ?? ""}
        medals={medals}
        accounts={accounts}
        policy={autofillPolicy}
        value={picker ? ((form.getFieldValue(picker) as number[] | undefined) ?? []) : []}
        onCancel={() => setPicker(null)}
        onOk={applyPicker}
      />
      <RoomPickerModal
        open={overridePicker !== null}
        field={overridePicker}
        rooms={rooms}
        value={overridePicker ? ((overrideForm.getFieldValue(overridePicker) as number[] | undefined) ?? []) : []}
        limit={null}
        watchStart=""
        medals={medals}
        accounts={accounts}
        policy={null}
        onCancel={() => setOverridePicker(null)}
        onOk={(ids) => {
          if (overridePicker) overrideForm.setFieldValue(overridePicker, ids);
          setOverridePicker(null);
        }}
      />
      <DanmakuContentModal
        open={poolOpen}
        pool={form.getFieldValue("danmaku_pool") ?? []}
        emoteRange={form.getFieldValue("danmaku_emote_range") ?? []}
        onCancel={() => setPoolOpen(false)}
        onOk={applyPool}
      />
      <AccessControlModal
        open={accessOpen}
        token={form.getFieldValue("access_token") ?? ""}
        origins={form.getFieldValue("allow_origins") ?? []}
        onCancel={() => setAccessOpen(false)}
        onOk={applyAccess}
      />
    </Flex>
  );
}
