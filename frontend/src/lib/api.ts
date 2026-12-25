export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

function describe(detail: unknown): string {
  if (typeof detail === "string") return detail;
  if (Array.isArray(detail)) return detail.map((d) => (typeof d?.msg === "string" ? d.msg.replace(/^Value error, /, "") : JSON.stringify(d))).join(" ; ");
  return JSON.stringify(detail);
}

export async function api<T = unknown>(path: string, init: { method?: string; json?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const headers: Record<string, string> = { "X-Studio-Request": "1", ...init.headers };
  if (init.json !== undefined) headers["Content-Type"] = "application/json";
  const res = await fetch(`/api${path}`, { method: init.method ?? "GET", headers, body: init.json !== undefined ? JSON.stringify(init.json) : undefined });
  if (res.status === 401) {
    // The session expired: unsaved work is in the local draft and is offered again after signing in.
    window.location.href = "/";
    throw new ApiError(401, "Authentification requise.");
  }
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new ApiError(res.status, body?.detail ? describe(body.detail) : res.statusText || `Erreur ${res.status}`);
  return body as T;
}
