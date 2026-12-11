/**
 * Login-контракт `mma web`:
 * - loopback без токена — обычный UI, auth не требуется;
 * - токен-режим — document отдаёт login-форму, API/SSE без cookie → 401;
 * - `POST /api/auth` верный токен → HttpOnly-cookie + 303 `/`; неверный → 401;
 * - токена нет в `Location`.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createWebUiState } from "../../src/modules/webui/state";
import { withServer, doFetch } from "../helpers/webui-server";

/** Чистое состояние без унаследованных env токена/хоста. */
function freshState(): ReturnType<typeof createWebUiState> {
  const prevToken = process.env.MMA_WEBUI_TOKEN;
  const prevHost = process.env.MMA_WEBUI_HOST;
  delete process.env.MMA_WEBUI_TOKEN;
  delete process.env.MMA_WEBUI_HOST;
  try {
    return createWebUiState();
  } finally {
    if (prevToken === undefined) delete process.env.MMA_WEBUI_TOKEN;
    else process.env.MMA_WEBUI_TOKEN = prevToken;
    if (prevHost === undefined) delete process.env.MMA_WEBUI_HOST;
    else process.env.MMA_WEBUI_HOST = prevHost;
  }
}

function postForm(base: string, path: string, token: string): Promise<Response> {
  return doFetch(`${base}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }).toString(),
  });
}

afterEach(() => {
  delete process.env.MMA_WEBUI_TOKEN;
  delete process.env.MMA_WEBUI_HOST;
});

describe("webui auth login", () => {
  it("loopback without a token needs no auth", async () => {
    const s = freshState();
    expect(s.token).toBeNull();
    await withServer(s, async (base) => {
      const doc = await doFetch(`${base}/`, { headers: { Accept: "text/html" } });
      expect(doc.status).toBe(200);
      expect(await doc.text()).toContain("<h1>hi</h1>");

      const api = await doFetch(`${base}/api/i18n`);
      expect(api.status).toBe(200);
    });
  });

  it("token mode serves the login form on a document navigation", async () => {
    const s = freshState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const doc = await doFetch(`${base}/`, { headers: { Accept: "text/html" } });
      expect(doc.status).toBe(200);
      const html = await doc.text();
      expect(html).toContain('method="post" action="/api/auth"');
      expect(html).toContain('name="token"');
      expect(html).toContain('src="/login.js"');
    });
  });

  it("serves the Enter fallback script only in token mode", async () => {
    const s = freshState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const js = await doFetch(`${base}/login.js`);
      expect(js.status).toBe(200);
      expect(js.headers.get("content-type")).toContain("javascript");
      expect(await js.text()).toContain("requestSubmit");
    });
    const open = freshState();
    await withServer(open, async (base) => {
      expect((await doFetch(`${base}/login.js`)).status).toBe(404);
    });
  });

  it("token mode rejects API and SSE without credentials", async () => {
    const s = freshState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      expect((await doFetch(`${base}/api/i18n`)).status).toBe(401);
      expect((await doFetch(`${base}/events`)).status).toBe(401);
    });
  });

  it("POST /api/auth with the right token sets a cookie and 303 to /", async () => {
    const s = freshState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const res = await postForm(base, "/api/auth", "s3cret");
      expect(res.status).toBe(303);
      expect(res.headers.get("location")).toBe("/");
      const cookie = res.headers.get("set-cookie") || "";
      expect(cookie).toContain("mma_web_auth=s3cret");
      expect(cookie).toContain("HttpOnly");
      expect(cookie).toContain("SameSite=Strict");
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain("Max-Age=");
      // Plain HTTP: Secure не выставляется, иначе браузер отбросит куку.
      expect(cookie).not.toContain("Secure");

      const authed = await doFetch(`${base}/api/i18n`, {
        headers: { Cookie: "mma_web_auth=s3cret" },
      });
      expect(authed.status).toBe(200);
    });
  });

  it("POST /api/auth with a wrong token answers 401 and the form", async () => {
    const s = freshState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const res = await postForm(base, "/api/auth", "nope");
      expect(res.status).toBe(401);
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.text()).toContain('action="/api/auth"');
    });
  });

  it("POST /api/auth accepts Origin: null but rejects real cross-origin", async () => {
    const s = freshState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const nullOrigin = await doFetch(`${base}/api/auth`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "null",
        },
        body: new URLSearchParams({ token: "s3cret" }).toString(),
      });
      expect(nullOrigin.status).toBe(303);

      const evil = await doFetch(`${base}/api/auth`, {
        method: "POST",
        redirect: "manual",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Origin: "http://evil.example",
        },
        body: new URLSearchParams({ token: "s3cret" }).toString(),
      });
      expect(evil.status).toBe(403);
    });
  });

  it("POST /api/auth is not active on a tokenless loopback bind", async () => {
    const s = freshState();
    await withServer(s, async (base) => {
      const res = await postForm(base, "/api/auth", "anything");
      expect(res.status).toBe(404);
    });
  });
});
