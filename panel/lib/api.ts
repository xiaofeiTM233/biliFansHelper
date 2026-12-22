// panel/lib/api.ts
const API_BASE = process.env.NEXT_PUBLIC_API_BASE ?? "";

// 同源相对路径，开发时可用 NEXT_PUBLIC_API_BASE 指向后端
export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const resp = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!resp.ok) {
    const detail = await resp.text();
    throw new Error(`${resp.status}: ${detail}`);
  }
  return resp.json() as Promise<T>;
}
