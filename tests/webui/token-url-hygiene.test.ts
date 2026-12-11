/**
 * Гигиена токена в URL: document-вход `?token=` → cookie + 302 без токена;
 * `/api/*` и `/events` по-прежнему принимают query-токен (EventSource).
 * Cookie: Max-Age и Secure только по TLS-сокету (без доверия к
 * `x-forwarded-proto`). Клиентский bootstrap страхует strip.
 */
import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { createWebUiState } from "../../src/modules/webui/state";
import { isSecureRequest, setAuthCookie } from "../../src/modules/webui/auth";
import { stripTokenFromUrl } from "../../src/modules/webui/assets/js/api";
import { withServer, doFetch } from "../helpers/webui-server";

describe("token URL hygiene", () => {
  it("redirects a document navigation to the same URL without token", async () => {
    const s = createWebUiState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/?token=s3cret&session=S1`, {
        headers: { Accept: "text/html" },
        redirect: "manual",
      });
      expect(res.status).toBe(302);
      expect(res.headers.get("location")).toBe("/?session=S1");
      const cookie = res.headers.get("set-cookie") || "";
      expect(cookie).toContain("mma_web_auth=s3cret");
      expect(cookie).toContain("Max-Age=");
      // plain HTTP: Secure не выставляется, иначе браузер отбросит куку.
      expect(cookie).not.toContain("Secure");
    });
  });

  it("does not redirect API requests with ?token=", async () => {
    const s = createWebUiState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/i18n?token=s3cret`, {
        headers: { Accept: "text/html" },
        redirect: "manual",
      });
      expect(res.status).toBe(200);
    });
  });

  it("trusts only the TLS socket for Secure, not x-forwarded-proto", () => {
    const proxied = {
      socket: {},
      headers: { "x-forwarded-proto": "https" },
    } as unknown as IncomingMessage;
    expect(isSecureRequest(proxied)).toBe(false);
    const tls = { socket: { encrypted: true }, headers: {} } as unknown as IncomingMessage;
    expect(isSecureRequest(tls)).toBe(true);

    const cookies: string[] = [];
    setAuthCookie(
      { setHeader: (_name: string, value: string) => cookies.push(value) } as never,
      { token: "t" },
      { secure: true },
    );
    expect(cookies[0]).toContain("Secure");
  });

  it("client bootstrap strips token but keeps other params and hash", () => {
    let replaced = "";
    stripTokenFromUrl(
      { href: "http://127.0.0.1:1234/?token=abc&session=S1#feed" },
      {
        replaceState: (_data, _unused, url) => {
          replaced = url ?? "";
        },
      },
    );
    expect(replaced).toBe("/?session=S1#feed");
  });

  it("client bootstrap is a no-op when token is absent", () => {
    let calls = 0;
    stripTokenFromUrl(
      { href: "http://127.0.0.1:1234/?session=S1" },
      {
        replaceState: () => {
          calls++;
        },
      },
    );
    expect(calls).toBe(0);
  });
});
