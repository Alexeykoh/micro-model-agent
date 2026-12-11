import { describe, it, expect } from "vitest";
import { createWebUiState } from "../src/modules/webui/state";
import { withServer, doFetch } from "./helpers/webui-server";

/**
 * Security-заголовки веб-поверхности и auth на статику (аудит §6.1/§6.2,
 * план `2026-10-12-harness-module-audit-fixes`, W6/Task 6.1).
 */

describe("webui: security-заголовки", () => {
  it("sends framing and content-type protection headers on the document", async () => {
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const r = await doFetch(`${base}/`);
      expect(r.status).toBe(200);
      expect(r.headers.get("x-frame-options")).toBe("DENY");
      expect(r.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
      expect(r.headers.get("x-content-type-options")).toBe("nosniff");
      expect(r.headers.get("referrer-policy")).toBe("no-referrer");
    });
  });

  it("static assets require auth on a token-protected bind (?token= rejected)", async () => {
    const s = createWebUiState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const denied = await doFetch(`${base}/app.js`);
      expect(denied.status).toBe(401);

      const queryDenied = await doFetch(`${base}/app.js?token=s3cret`);
      expect(queryDenied.status).toBe(401);

      const allowed = await doFetch(`${base}/app.js`, { headers: { "x-mma-token": "s3cret" } });
      expect(allowed.status).toBe(200);
    });
  });

  it("the document serves a login form until the cookie is set", async () => {
    const s = createWebUiState();
    s.token = "s3cret";
    await withServer(s, async (base) => {
      const denied = await doFetch(`${base}/`, { headers: { Accept: "text/html" } });
      expect(denied.status).toBe(200);
      expect(await denied.text()).toContain('action="/api/auth"');
      expect(denied.headers.get("set-cookie")).toBeNull();

      const allowed = await doFetch(`${base}/`, {
        headers: { Accept: "text/html", Cookie: "mma_web_auth=s3cret" },
      });
      expect(allowed.status).toBe(200);
      expect(await allowed.text()).toContain("<h1>hi</h1>");
    });
  });

  it("keeps static open without a token (loopback dev)", async () => {
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/app.js`);
      expect(res.status).toBe(200);
    });
  });
});
