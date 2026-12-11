// REST helper for the `mma web` frontend. Auth rides the HttpOnly
// `mma_web_auth` cookie set by `POST /api/auth` — the token is never read from
// or written to the URL, and no header is needed in the browser.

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
