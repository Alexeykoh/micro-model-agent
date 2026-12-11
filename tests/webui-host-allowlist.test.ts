/**
 * `Host` allowlist — анти-DNS-rebinding: имя вне списка (evil.example) не
 * попадает в API даже при loopback-соединении; loopback и literal-IP проходят.
 */
import { afterEach, describe, expect, it } from "vitest";
import { request } from "node:http";
import { createWebUiState } from "../src/modules/webui/state";
import { hostAllowed, normalizeHostHeader } from "../src/modules/webui/auth";
import { withServer } from "./helpers/webui-server";

interface RawResponse {
  status: number;
}

function rawGet(port: number, host: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/",
        method: "GET",
        headers: { Host: host },
        setHost: false,
      },
      (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

afterEach(() => {
  // withServer сам закрывает сервер (локальный createServer).
});

describe("Host allowlist", () => {
  it("normalises host:port, IPv6 and IPv4", () => {
    expect(normalizeHostHeader("127.0.0.1:7333")).toBe("127.0.0.1");
    expect(normalizeHostHeader("LOCALHOST:80")).toBe("localhost");
    expect(normalizeHostHeader("[::1]:7333")).toBe("[::1]");
    expect(normalizeHostHeader("::1")).toBe("::1");
    expect(normalizeHostHeader("bad host")).toBe("bad host");
    expect(normalizeHostHeader(undefined)).toBeNull();
  });

  it("allows loopback, literal IP and the configured host only", () => {
    expect(hostAllowed("127.0.0.1:9", [])).toBe(true);
    expect(hostAllowed("localhost:9", [])).toBe(true);
    expect(hostAllowed("[::1]:9", [])).toBe(true);
    expect(hostAllowed("192.168.1.5:9", [])).toBe(true);
    expect(hostAllowed("web.internal", ["web.internal"])).toBe(true);
    expect(hostAllowed("evil.example", ["127.0.0.1"])).toBe(false);
    expect(hostAllowed("", [])).toBe(false);
  });

  it("rejects a DNS-rebinding Host header with 400", async () => {
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const port = Number(new URL(base).port);
      expect((await rawGet(port, `evil.example:${port}`)).status).toBe(400);
    });
  });

  it("accepts loopback and IPv4 Host headers", async () => {
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const port = Number(new URL(base).port);
      expect((await rawGet(port, `127.0.0.1:${port}`)).status).toBe(200);
      expect((await rawGet(port, `localhost:${port}`)).status).toBe(200);
      expect((await rawGet(port, `[::1]:${port}`)).status).toBe(200);
    });
  });
});
