// panel/lib/api.ts
const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";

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

// 同源相对路径，开发时可用 NEXT_PUBLIC_API_BASE 指向后端
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!resp.ok) {
    throw new Error(`${resp.status}: ${await readError(resp)}`);
  }
  return resp.json() as Promise<T>;
}
