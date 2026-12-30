// panel/lib/connection.ts
import { useSyncExternalStore } from "react";

// 构建期可用 NEXT_PUBLIC_API_BASE 指定默认服务端；未指定时公共面板预填本机地址，由用户按需修改
const BUILD_API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";
export const DEFAULT_API_BASE = BUILD_API_BASE || "http://127.0.0.1:5700";
const STORAGE_KEY = "fansmedal_panel.connection";

// checking 仅用于首次挂载时的验证，避免登录表单闪现
export type ConnectionStatus = "checking" | "connected" | "disconnected";

export interface Connection {
  // 后端根地址，空字符串表示与面板同源
  apiBase: string;
  token: string;
  // 未勾选记住时令牌只留在内存，刷新页面后需重新填写
  remember: boolean;
  // 打开面板时是否自动用已保存的配置验证连接，关闭后直接显示连接表单
  autoConnect: boolean;
}

export interface ConnectionState {
  connection: Connection;
  status: ConnectionStatus;
  error: string;
}

function readStored(): Partial<Connection> {
  if (typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Partial<Connection>) : {};
  } catch {
    return {};
  }
}

function createInitialState(): ConnectionState {
  const stored = readStored();
  return {
    connection: {
      apiBase: normalizeBaseUrl(stored.apiBase ?? BUILD_API_BASE),
      token: stored.token ?? "",
      remember: Boolean(stored.remember && stored.token),
      autoConnect: stored.autoConnect ?? true,
    },
    // 首次渲染固定为加载态，与静态导出的预渲染结果一致；是否自动连接由 verify 在挂载后判断
    status: "checking",
    error: "",
  };
}

let state = createInitialState();
const listeners = new Set<() => void>();

function setState(patch: Partial<ConnectionState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

export function getConnection(): Connection {
  return state.connection;
}

export function useConnection(): ConnectionState {
  return useSyncExternalStore(subscribe, () => state, () => state);
}

function persist(): void {
  if (typeof window === "undefined") return;
  // 不记住时落盘内容不含令牌，下次打开只需重填令牌
  const { apiBase, remember, autoConnect } = state.connection;
  const data: Connection = remember
    ? state.connection
    : { apiBase, token: "", remember, autoConnect };
  window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
}

// 单独用 fetch 而不走 api()：验证失败时要区分令牌错误与地址错误，且不能触发登出逻辑
async function requestVerify(connection: Connection): Promise<void> {
  const headers: Record<string, string> = {};
  if (connection.token) headers.Authorization = `Bearer ${connection.token}`;
  let resp: Response;
  try {
    resp = await fetch(`${connection.apiBase}/api/auth/verify`, { headers });
  } catch {
    throw new Error("无法连接服务端，请确认服务端已启动且地址正确");
  }
  if (resp.status === 401) throw new Error("访问令牌缺失或不正确");
  // 面板静态站点自身没有接口，同源请求落到静态服务器会得到 404
  if (resp.status === 404) throw new Error("该地址没有服务端，请填写服务端地址");
  if (!resp.ok) throw new Error(`服务端响应异常（${resp.status}）`);
}

function applyResult(connection: Connection, error: string): void {
  if (error) {
    setState({ connection, status: "disconnected", error });
    return;
  }
  setState({ connection, status: "connected", error: "" });
}

// 首次挂载时用已保存的配置验证一次；用户关闭了自动连接则跳过，服务端未启用鉴权时直接进入
export async function verify(): Promise<void> {
  if (!state.connection.autoConnect) {
    setState({ status: "disconnected" });
    return;
  }
  setState({ status: "checking", error: "" });
  const connection = state.connection;
  try {
    await requestVerify(connection);
    applyResult(connection, "");
  } catch (e) {
    applyResult(connection, e instanceof Error ? e.message : String(e));
  }
}

export async function connect(input: {
  apiBase: string;
  token: string;
  remember: boolean;
  autoConnect: boolean;
}): Promise<string> {
  const connection: Connection = {
    apiBase: normalizeBaseUrl(input.apiBase),
    token: input.token.trim(),
    remember: input.remember,
    autoConnect: input.autoConnect,
  };
  let error = "";
  try {
    await requestVerify(connection);
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  // 地址即使连不上也记住，便于下次修改而不是重填
  applyResult(connection, error);
  persist();
  return error;
}

// 清除已保存配置：回到首次打开的表单，并记住关闭自动连接，否则下次打开仍会自动验证
export function resetAll(): void {
  setState({
    connection: { apiBase: "", token: "", remember: false, autoConnect: false },
    status: "disconnected",
    error: "",
  });
  persist();
}

// 令牌失效或被服务端更换时由 api() 调用：清掉令牌回到连接表单，保留地址以免重填
export function markUnauthorized(): void {
  setState({
    connection: { ...state.connection, token: "" },
    status: "disconnected",
    error: "访问令牌缺失或不正确，请重新输入",
  });
  persist();
}

export function logout(): void {
  setState({
    connection: { ...state.connection, token: "" },
    status: "disconnected",
    error: "",
  });
  persist();
}

// 设置页修改令牌后同步本地凭据，否则下一次请求就会因旧令牌被登出
export function applyLocalToken(token: string): void {
  setState({ connection: { ...state.connection, token: token.trim() } });
  persist();
}
