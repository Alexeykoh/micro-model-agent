/**
 * Гигиена токена в URL: `?token=` не принимается ни документом, ни `/api/*`,
 * ни `/events`; cookie ставится только формой логина. Secure — только по TLS.
 */
import { describe, expect, it } from "vitest";
import type { IncomingMessage } from "node:http";
import { createWebUiState } from "../../src/modules/webui/state";
import { isSecureRequest, setAuthCookie } from "../../src/modules/webui/auth";
import { withServer, doFetch } from "../helpers/webui-server";

describe("token stays out of the URL", () => {
  it("document `?token=` is not a sign-in: login form, no cookie", async () => {
    const s = createWebUiState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/?token=s3cret&session=S1`, {
        headers: { Accept: "text/html" },
        redirect: "manual",
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("location")).toBeNull();
      expect(res.headers.get("set-cookie")).toBeNull();
      expect(await res.text()).toContain('action="/api/auth"');
    });
  });

  it("API `?token=` is rejected with 401", async () => {
    const s = createWebUiState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/i18n?token=s3cret`, { redirect: "manual" });
      expect(res.status).toBe(401);
    });
  });

  it("SSE `?token=` is rejected with 401", async () => {
    const s = createWebUiState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/events?token=s3cret`, { redirect: "manual" });
      expect(res.status).toBe(401);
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
});
