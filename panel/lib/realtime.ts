// panel/lib/realtime.ts
import { useEffect, useSyncExternalStore, useRef } from "react";
import { getConnection } from "./connection";

// 服务端经 /api/ws 推送的事件：snapshot 连接即发一次，state 表示任务状态有变更，log 为新增的一条日志
export type RealtimeEvent =
  | { type: "snapshot" }
  | { type: "state" }
  | { type: "log"; time: string; level: string; message: string };

export type RealtimeStatus = "idle" | "connecting" | "open" | "closed";

type EventHandler = (event: RealtimeEvent) => void;

// 重连退避：首次 1 秒后逐次翻倍，上限 30 秒，连上后归零
const BASE_RETRY_MS = 1000;
const MAX_RETRY_MS = 30000;

let socket: WebSocket | null = null;
let status: RealtimeStatus = "idle";
let retries = 0;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
// 是否需要维持连接，由 HTTP 连接状态决定；为 false 时断开不再重连
let desired = false;
const statusListeners = new Set<() => void>();
const eventListeners = new Set<EventHandler>();

function setStatus(next: RealtimeStatus): void {
  if (status === next) return;
  status = next;
  statusListeners.forEach((listener) => listener());
}

function subscribeStatus(listener: () => void): () => void {
  statusListeners.add(listener);
  return () => statusListeners.delete(listener);
}

function wsUrl(): string {
  const { apiBase } = getConnection();
  // 与面板同源部署时 apiBase 为空，沿用当前页面的协议与主机
  if (apiBase) return `${apiBase.replace(/^http/, "ws")}/api/ws`;
  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${window.location.host}/api/ws`;
}

function connect(): void {
  if (!desired || socket) return;
  if (retryTimer !== undefined) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  setStatus("connecting");
  const { token } = getConnection();
  const url = token ? `${wsUrl()}?token=${encodeURIComponent(token)}` : wsUrl();
  const ws = new WebSocket(url);
  socket = ws;
  // 以下回调都先核对当前实例，stopRealtime 关闭旧连接后迟到的回调不得改动状态或触发重连
  ws.onopen = () => {
    if (socket !== ws) return;
    retries = 0;
    setStatus("open");
  };
  ws.onmessage = (ev) => {
    if (socket !== ws) return;
    try {
      const event = JSON.parse(ev.data as string) as RealtimeEvent;
      eventListeners.forEach((listener) => listener(event));
    } catch {
      // 无法解析的帧直接丢弃，不影响后续事件
    }
  };
  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    setStatus("closed");
    if (!desired) return;
    const delay = Math.min(BASE_RETRY_MS * 2 ** retries, MAX_RETRY_MS);
    retries += 1;
    retryTimer = setTimeout(connect, delay);
  };
}

export function startRealtime(): void {
  desired = true;
  connect();
}

export function stopRealtime(): void {
  desired = false;
  if (retryTimer !== undefined) {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }
  retries = 0;
  const ws = socket;
  socket = null;
  setStatus("idle");
  ws?.close();
}

export function useRealtimeStatus(): RealtimeStatus {
  return useSyncExternalStore(subscribeStatus, () => status, () => status);
}

// 订阅实时事件并返回通道是否可用；回调经 ref 转发，页面不必为保持函数身份稳定而额外 useCallback
export function useRealtime(handler: EventHandler): boolean {
  const handlerRef = useRef(handler);
  useEffect(() => {
    handlerRef.current = handler;
  });
  useEffect(() => {
    const listener: EventHandler = (event) => handlerRef.current(event);
    eventListeners.add(listener);
    return () => {
      eventListeners.delete(listener);
    };
  }, []);
  return useRealtimeStatus() === "open";
}
