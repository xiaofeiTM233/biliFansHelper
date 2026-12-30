// panel/lib/api.ts
import { getConnection, markUnauthorized } from "./connection";

async function readError(resp: Response): Promise<string> {
  const text = await resp.text();
  try {
    const data = JSON.parse(text);
    if (typeof data.detail === "string") return data.detail;
    if (Array.isArray(data.detail)) {
      return data.detail
        .map((item: { msg?: string }) => item.msg ?? JSON.stringify(item))
        .join("; ");
    }
  } catch {
    // 非 JSON 错误体直接返回原文
  }
  return text;
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const { apiBase, token } = getConnection();
  const headers = new Headers(init?.headers);
  // 只在带请求体时声明 JSON 类型，GET 轮询若带该头在跨域部署下会每轮都触发预检
  if (init?.body !== undefined && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const resp = await fetch(`${apiBase}${path}`, { ...init, headers });
  if (resp.status === 401) {
    markUnauthorized();
    throw new Error("访问令牌缺失或不正确");
  }
  if (!resp.ok) {
    throw new Error(`${resp.status}: ${await readError(resp)}`);
  }
  return resp.json() as Promise<T>;
}
