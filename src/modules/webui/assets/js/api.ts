// REST helper for the `mma web` frontend. The `?token=` query carries auth
// for non-loopback binds (EventSource and fetch share it); same-origin POSTs
// additionally rely on the `mma_web_auth` cookie the server sets.

export const token =
  typeof location !== "undefined" ? new URLSearchParams(location.search).get("token") || "" : "";

/**
 * Убирает `token` из адресной строки после загрузки (страховка к серверному
 * 302): токен не должен оседать в истории/закладках. Прочие параметры и hash
 * сохраняются. `token` этого модуля уже прочитан — API/SSE текущей страницы
 * продолжат им пользоваться; перезагрузка пойдёт по cookie.
 */
export function stripTokenFromUrl(
  loc: { href: string } = location,
  hist: { replaceState: (data: unknown, unused: string, url?: string) => void } = history,
): void {
  const url = new URL(loc.href);
  if (!url.searchParams.has("token")) return;
  url.searchParams.delete("token");
  hist.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

/** Автозапуск на импорте `app.js`: токен уходит из URL сразу после чтения. */
if (typeof location !== "undefined" && typeof history !== "undefined") stripTokenFromUrl();

export interface ApiResponse<T = unknown> {
  ok: boolean;
  status: number;
  data: T | null;
}

export interface ApiOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: unknown;
}

export async function api<T = unknown>(
  path: string,
  opts: ApiOptions = {},
): Promise<ApiResponse<T>> {
  const headers: Record<string, string> = Object.assign({}, opts.headers || {});
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (token) headers["x-mma-token"] = token;
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method || "GET",
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    return { ok: false, status: 0, data: null };
  }
  let data: T | null = null;
  try {
    data = (await res.json()) as T;
  } catch {
    data = null;
  }
  return { ok: res.ok, status: res.status, data };
}
