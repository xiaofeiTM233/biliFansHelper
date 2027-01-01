// panel/lib/types.ts
export type TaskProgress = { done: boolean; got: number; limit: number };

export type Room = {
  room_id: number;
  anchor_id: number;
  nick: string;
  medal_level: number;
  today_feed: number;
  intimacy: number;
  next_intimacy: number;
  reach_free_limit: boolean;
  // 牌子是否点亮，false 为全灰，全灰时跳过所有任务
  is_lighted: boolean;
  // 点亮来源：0 正常点亮，1 半灰
  light_source: number;
  // 储值任务已存储的亲密度
  free_intimacy: number;
  live_status: number;
  tasks: Record<string, TaskProgress>;
  panel_checked: boolean;
  // 今日执行失败的任务类型，再次执行成功后清除
  failed_tasks: string[];
  // 当日工具自己的执行记录：是否已点赞、已发弹幕条数、是否已看完，面板进度仅作展示
  like_reported: boolean;
  danmaku_sent: number;
  watch_done: boolean;
};

export type AccountMedals = { account: string; rooms: Room[] };

export type Account = {
  uid: number;
  name: string;
  access_key: string;
  enabled: boolean;
  overrides: Partial<Settings>;
  rooms?: number;
};

export type AccountStatus = {
  account: string;
  rooms: number;
  live: number;
  watching: number;
  // 正在观看的房间昵称，未观看时为空
  watching_room: string;
  // 串行队列里等待观看的房间数
  watch_queue: number;
  pending: number;
  pending_danmaku: number;
  pending_like: number;
  pending_watch: number;
  // 当日由本工具执行完成的次数，弹幕附带发送条数
  danmaku_done: number;
  danmaku_sent: number;
  like_done: number;
  watch_done: number;
};

export type TaskMode = "manual" | "auto" | "scheduled";
// 观看没有定时模式，自动为到达开始时间按顺序观看一轮
export type WatchMode = "manual" | "auto";

export type NotifyChannelType =
  | "qmsgv3"
  | "serverchan"
  | "pushplus"
  | "bark"
  | "telegram"
  | "wecom"
  | "dingtalk"
  | "webhook";

export type NotifyChannel = {
  id: string;
  type: NotifyChannelType;
  name: string;
  enabled: boolean;
  config: Record<string, unknown>;
};

export type NotifySettings = {
  enabled: boolean;
  on_task_complete: boolean;
  on_error: boolean;
  daily_summary_enabled?: boolean;
  daily_summary_time?: string;
  channels: NotifyChannel[];
};

export type Settings = {
  danmaku_mode: TaskMode;
  like_mode: TaskMode;
  watch_mode: WatchMode;
  danmaku_times: string[];
  like_times: string[];
  like_cd: number;
  like_rounds: number;
  like_count: number;
  danmaku_cd: number;
  danmaku_count: number;
  danmaku_pool: string[];
  danmaku_emote_range: number[];
  min_intimacy_threshold: number;
  storage_full_danmaku: boolean;
  storage_full_like: boolean;
  storage_full_watch: boolean;
  whitelist: number[];
  blacklist: number[];
  interval: number;
  watch_order_start: string;
  watch_order_rooms: number[];
  watch_order_autofill: boolean;
  // 非空时全部接口需携带 Bearer 令牌，空表示服务端未启用鉴权
  access_token: string;
  // 允许跨域访问接口的前端来源，面板与服务端分离部署时需要
  allow_origins: string[];
  notify?: NotifySettings;
};

export type LogItem = { time: string; level: string; message: string };

export const TASK_TYPES = ["sendDanmu", "like", "watchLive"] as const;

export const TASK_LABELS: Record<string, string> = {
  sendDanmu: "弹幕",
  like: "点赞",
  watchLive: "观看",
};

export const MEDAL_MAX_LEVEL = 120;
// 每日免费亲密度上限
export const DAILY_FEED_MAX = 30;
// 每房间每日弹幕上限，与后端 DANMAKU_DAILY_LIMIT 一致
export const DANMAKU_DAILY_LIMIT = 10;

export function isMaxLevel(room: Room): boolean {
  return room.medal_level >= MEDAL_MAX_LEVEL;
}

// 牌子点亮状态文案：全灰、半灰、点亮
export function medalLighting(room: Room): string {
  if (!room.is_lighted) return "全灰";
  return room.light_source === 1 ? "半灰" : "点亮";
}

export type RoomStatus = "pending" | "done" | "skipped";

// 与后端 pending_rooms 的过滤口径保持一致，用于状态列与筛选
export function roomStatus(room: Room, settings?: Settings | null): RoomStatus {
  // 全灰牌子不接任何任务，与后端 pending_rooms 口径一致
  if (!room.is_lighted) return "skipped";
  if (settings?.min_intimacy_threshold && room.today_feed >= settings.min_intimacy_threshold) {
    return "skipped";
  }
  if (settings?.whitelist?.length && !settings.whitelist.includes(room.anchor_id)) return "skipped";
  if (settings?.blacklist?.includes(room.anchor_id)) return "skipped";
  // 三类任务是否做完只看工具自己的当日记录，与后端口径一致
  if (TASK_TYPES.every((type) => taskFinished(room, type))) return "done";
  return "pending";
}

// 单类任务是否已做完只看工具自己的当日记录，面板进度仅作展示
export function taskFinished(room: Room, type: string): boolean {
  if (type === "sendDanmu") return room.danmaku_sent >= DANMAKU_DAILY_LIMIT;
  if (type === "like") return room.like_reported;
  return room.watch_done;
}

export function summarize(rooms: Room[]) {
  const effective = rooms.filter((room) => !isMaxLevel(room));
  const doneByType: Record<string, number> = {};
  for (const type of TASK_TYPES) {
    doneByType[type] = effective.filter((room) => taskFinished(room, type)).length;
  }
  const doneTasks = TASK_TYPES.reduce((sum, type) => sum + doneByType[type], 0);
  return {
    roomCount: rooms.length,
    effectiveCount: effective.length,
    doneByType,
    doneTasks,
    totalTasks: effective.length * TASK_TYPES.length,
    live: rooms.filter((room) => room.live_status === 1).length,
  };
}

export function nextDanmakuTime(
  times: string[],
  now: Date | null
): { time: string; hint: string } | null {
  if (!now || !times.length) return null;
  const parsed = times
    .map((text) => {
      const [h, m] = text.split(":").map(Number);
      return { time: text, minutes: h * 60 + m };
    })
    .filter((item) => Number.isFinite(item.minutes))
    .sort((a, b) => a.minutes - b.minutes);
  if (!parsed.length) return null;
  const current = now.getHours() * 60 + now.getMinutes();
  const next = parsed.find((item) => item.minutes > current);
  if (next) {
    const diff = next.minutes - current;
    return { time: next.time, hint: `${Math.floor(diff / 60)} 小时 ${diff % 60} 分后` };
  }
  const first = parsed[0];
  const diff = 1440 - current + first.minutes;
  return { time: first.time, hint: `明日 ${Math.floor(diff / 60)} 小时 ${diff % 60} 分后` };
}

const AVATAR_COLORS = [
  "#3b5bdb",
  "#2f9e44",
  "#e8590c",
  "#7048e8",
  "#0c8599",
  "#c2255c",
  "#f08c00",
  "#4263eb",
  "#ae3ec9",
];

export function avatarColor(nick: string): string {
  let hash = 0;
  for (const ch of nick) hash = (hash * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
  return AVATAR_COLORS[hash % AVATAR_COLORS.length];
}
