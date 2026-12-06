/**
 * W10.1: тенант процесса — авторитетный источник authz (silo: 1 процесс = 1 тенант).
 *
 * Заголовок `X-Mma-Tenant` не задаёт тенанта, а сверяется с ним: чужой тенант —
 * 403 до маршрута, поэтому ни задачи, ни сессии, ни SSE чужого тенанта не видны.
 */
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentResult } from "../../src/core/types";
import type { AppConfig } from "../../src/config/types";
import { startAgentService } from "../../src/modules/service/module";
import type { ServiceDeps } from "../../src/modules/service/state";
import { defaultOutputBus } from "../../src/output";
import { httpJson } from "./http-client";
import { cleanupServiceDir, firstSessionId, makeServiceDeps, tempServiceDir } from "./harness";

let dir: string;
let stop: (() => void) | undefined;

function fastAgent(text: string) {
  return {
    async run(_input: string, onChunk?: (c: string) => void): Promise<AgentResult> {
      onChunk?.(text);
      return { success: true, text, iterationCount: 1 };
    },
    setPromptIO() {},
    shutdown() {},
  };
}

beforeEach(() => {
  dir = tempServiceDir();
});

afterEach(() => {
  stop?.();
  stop = undefined;
  cleanupServiceDir(dir);
});

function deps(patch?: (c: AppConfig) => void): ServiceDeps {
  return makeServiceDeps({ dir, agent: fastAgent("ok"), ...(patch ? { patch } : {}) });
}

async function boot(patch?: (c: AppConfig) => void): Promise<string> {
  const svc = startAgentService(deps(patch));
  stop = svc.stop;
  return await svc.url;
}

const acme = (c: AppConfig) => {
  c.service.tenant = "acme";
};

describe("tenant authz (silo)", () => {
  it("rejects a foreign X-Mma-Tenant before any route runs", async () => {
    const url = await boot(acme);
    const foreign = { "X-Mma-Tenant": "globex" };
    const sid = await firstSessionId(url);

    expect((await httpJson(`${url}/v1/sessions`, { headers: foreign })).status).toBe(403);
    expect((await httpJson(`${url}/v1/sessions/${sid}`, { headers: foreign })).status).toBe(403);
    expect((await httpJson(`${url}/v1/tasks/job_x`, { headers: foreign })).status).toBe(403);
    expect(
      (
        await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
          method: "POST",
          json: { input: "x", mode: "job" },
          headers: foreign,
        })
      ).status,
    ).toBe(403);
    expect(
      (await httpJson(`${url}/v1/sessions/${sid}/events`, { headers: foreign })).status,
    ).toBe(403);
  });

  it("accepts the process tenant both explicitly and by omission", async () => {
    const url = await boot(acme);
    const explicit = await httpJson(`${url}/v1/sessions`, {
      headers: { "X-Mma-Tenant": "acme" },
    });
    expect(explicit.status).toBe(200);
    expect((await httpJson(`${url}/v1/sessions`)).status).toBe(200);

    const sid = await firstSessionId(url);
    const submitted = await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: { input: "x", mode: "job", wait: true },
      headers: { "X-Mma-Tenant": "acme" },
    });
    expect(submitted.status).toBe(200);
    expect(submitted.json.status).toBe("succeeded");
    const read = await httpJson(`${url}/v1/tasks/${submitted.json.jobId}`, {
      headers: { "X-Mma-Tenant": "acme" },
    });
    expect(read.status).toBe(200);
  });

  it("does not accept a tenant header when the process has no tenant", async () => {
    const url = await boot();
    const res = await httpJson(`${url}/v1/sessions`, { headers: { "X-Mma-Tenant": "acme" } });
    expect(res.status).toBe(403);
    expect((await httpJson(`${url}/v1/sessions`)).status).toBe(200);
  });

  it("records the process tenant in the session log even without the header", async () => {
    const url = await boot(acme);
    const sid = await firstSessionId(url);
    await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: { input: "x", mode: "job", wait: true },
    });
    const entries = readFileSync(join(dir, sid, "session.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const serviceTask = entries.find((e) => e.type === "service_task");
    expect(serviceTask?.tenantId).toBe("acme");
  });

  it("404s a task owned by another tenant even inside the same process", async () => {
    const svc = startAgentService(deps(acme));
    stop = svc.stop;
    const url = await svc.url;
    const foreign = svc.state.tasks.create({
      sessionId: (await firstSessionId(url)),
      mode: "job",
      input: "secret",
      tenant: { tenantId: "globex" },
    });
    const res = await httpJson(`${url}/v1/tasks/${foreign.jobId}`);
    expect(res.status).toBe(404);
  });
});

/**
 * Проверенный principal из control plane (спека 2026-12-01): tier/scopes
 * выдаёт подписанный HMAC-токен, а не заголовки клиента.
 */
const SECRET = "svc-principal-secret-0123456789abcdef";
const TOKEN_HEADER = "X-Mma-Principal-Token";

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

function sign(claims: Record<string, unknown>, secret = SECRET): string {
  const body = Buffer.from(
    JSON.stringify({ iat: nowSec(), exp: nowSec() + 300, ...claims }),
  ).toString("base64url");
  const sig = createHmac("sha256", secret).update(`v1.${body}`).digest("base64url");
  return `v1.${body}.${sig}`;
}

function authzDeps(patch?: (c: AppConfig) => void): ServiceDeps {
  return makeServiceDeps({
    dir,
    agent: fastAgent("ok"),
    principalSecret: SECRET,
    patch: (c) => {
      acme(c);
      c.service.authz = { enforce: true };
      patch?.(c);
    },
  });
}

async function bootAuthz(patch?: (c: AppConfig) => void): Promise<string> {
  const config = authzDeps(patch);
  const svc = startAgentService(config);
  stop = svc.stop;
  return await svc.url;
}

function signed(claims: Record<string, unknown> = {}): string {
  return sign({
    sub: "u-1",
    tenant: "acme",
    tier: "enterprise",
    scopes: ["read", "write", "admin"],
    ...claims,
  });
}

function problemType(res: { json: Record<string, unknown> }): string {
  return String(res.json.type ?? "");
}

describe("tier/scopes from a verified principal", () => {
  it("lets a write-scoped principal mutate and read", async () => {
    const url = await bootAuthz();
    const headers = { [TOKEN_HEADER]: signed({ tier: "pro", scopes: ["read", "write"] }) };

    const created = await httpJson(`${url}/v1/sessions`, {
      method: "POST",
      json: { name: "by-pro" },
      headers,
    });
    expect(created.status).toBe(201);
    expect((await httpJson(`${url}/v1/sessions`, { headers })).status).toBe(200);
  });

  it("denies free tier a write even when the token lists write", async () => {
    const url = await bootAuthz();
    const token = signed({ tier: "free", scopes: ["read", "write"] });
    const headers = { [TOKEN_HEADER]: token };

    expect(
      (await httpJson(`${url}/v1/sessions`, { method: "POST", json: {}, headers })).status,
    ).toBe(403);
    expect((await httpJson(`${url}/v1/sessions`, { headers })).status).toBe(200);

    const denied = await httpJson(`${url}/v1/sessions`, {
      method: "POST",
      json: {},
      headers,
    });
    expect(problemType(denied)).toBe("https://mma.dev/errors/forbidden");
    expect(denied.body).not.toContain(token);
  });

  it("does not let read scope write", async () => {
    const url = await bootAuthz();
    const headers = { [TOKEN_HEADER]: signed({ tier: "pro", scopes: ["read"] }) };
    const res = await httpJson(`${url}/v1/sessions`, { method: "POST", json: {}, headers });
    expect(res.status).toBe(403);
    expect(String(res.json.detail)).toContain("write");
  });

  it("rejects a bad signature, an expired token and a missing token with 401", async () => {
    const url = await bootAuthz();
    const badSignature = sign(
      { sub: "u-1", tenant: "acme", tier: "pro", scopes: ["read"] },
      "another-secret-0123456789abcdefghij",
    );
    const expired = signed({ exp: nowSec() - 10, iat: nowSec() - 400 });

    for (const headers of [
      { [TOKEN_HEADER]: badSignature },
      { [TOKEN_HEADER]: expired },
      {},
    ]) {
      const res = await httpJson(`${url}/v1/sessions`, { headers });
      expect(res.status).toBe(401);
      expect(problemType(res)).toBe("https://mma.dev/errors/unauthorized");
      expect(res.body).not.toContain(badSignature);
      expect(res.body).not.toContain(expired);
    }
  });

  it("does not serve a foreign tenant named by a valid signed token", async () => {
    const url = await bootAuthz();
    const token = signed({ tenant: "globex" });
    const res = await httpJson(`${url}/v1/sessions`, { headers: { [TOKEN_HEADER]: token } });
    expect(res.status).toBe(403);
    expect(problemType(res)).toBe("https://mma.dev/errors/tenant-mismatch");
  });

  it("keeps the legacy silo path when enforcement is off", async () => {
    const url = await boot(acme);
    expect((await httpJson(`${url}/v1/sessions`)).status).toBe(200);
    expect(
      (await httpJson(`${url}/v1/sessions`, { method: "POST", json: {} })).status,
    ).toBe(201);
  });

  it("requires admin for process config mutations", async () => {
    const url = await bootAuthz();
    const writer = { [TOKEN_HEADER]: signed({ tier: "pro", scopes: ["read", "write"] }) };
    const denied = await httpJson(`${url}/v1/host/config`, {
      method: "POST",
      json: { key: "logLevel", value: "debug" },
      headers: writer,
    });
    expect(denied.status).toBe(403);
    expect(String(denied.json.detail)).toContain("admin");

    const admin = { [TOKEN_HEADER]: signed({ tier: "enterprise" }) };
    expect((await httpJson(`${url}/v1/host/config`, { headers: admin })).status).toBe(200);
  });

  it("takes principal/tier/scopes from the token, not from untrusted headers", async () => {
    const url = await bootAuthz();
    const token = signed({ sub: "u-real", tier: "pro", scopes: ["read", "write"] });
    const headers = { [TOKEN_HEADER]: token, "X-Mma-Principal": "u-spoof" };
    const sid = await firstSessionId(url, headers);
    const res = await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: { input: "x", mode: "job", wait: true },
      headers,
    });
    expect(res.status).toBe(200);

    const entries = readFileSync(join(dir, sid, "session.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const task = entries.find((e) => e.type === "service_task");
    expect(task?.principalId).toBe("u-real");
    expect(task?.tier).toBe("pro");
    expect(task?.scopes).toEqual(["read", "write"]);
  });

  it("ignores spoofed X-Mma-Tier/X-Mma-Scopes headers", async () => {
    const url = await bootAuthz();
    const token = signed({ sub: "u-real", tier: "free", scopes: ["read"] });
    const spoofed = {
      [TOKEN_HEADER]: token,
      "X-Mma-Tier": "enterprise",
      "X-Mma-Scopes": "read,write,admin",
    };

    const denied = await httpJson(`${url}/v1/sessions`, {
      method: "POST",
      json: {},
      headers: spoofed,
    });
    expect(denied.status).toBe(403);
    expect(problemType(denied)).toBe("https://mma.dev/errors/forbidden");
    expect(String(denied.json.detail)).toContain("write");

    expect((await httpJson(`${url}/v1/sessions`, { headers: spoofed })).status).toBe(200);
  });

  it("writes only labels to audit and never the token or secret", async () => {
    const url = await bootAuthz();
    const token = signed({ tier: "free", scopes: ["read"] });
    const events: string[] = [];
    const off = defaultOutputBus.subscribe((event) => events.push(JSON.stringify(event)));
    try {
      await httpJson(`${url}/v1/sessions`, {
        method: "POST",
        json: {},
        headers: { [TOKEN_HEADER]: token },
      });
    } finally {
      off();
    }
    const audit = events.filter((line) => line.includes("authz denied"));
    expect(audit.length).toBeGreaterThan(0);
    for (const line of audit) {
      expect(line).not.toContain(token);
      expect(line).not.toContain(SECRET);
      expect(line).toContain("forbidden_scope");
    }
  });

  it("fails closed at startup without a strong principal secret", async () => {
    const saved = process.env.MMA_SERVICE_PRINCIPAL_SECRET;
    delete process.env.MMA_SERVICE_PRINCIPAL_SECRET;
    try {
      const missing = startAgentService(
        makeServiceDeps({ dir, patch: (c) => (c.service.authz = { enforce: true }) }),
      );
      await expect(missing.url).rejects.toThrow(/MMA_SERVICE_PRINCIPAL_SECRET/);
      missing.stop();

      const weak = startAgentService(
        makeServiceDeps({
          dir,
          principalSecret: "short",
          patch: (c) => (c.service.authz = { enforce: true }),
        }),
      );
      await expect(weak.url).rejects.toThrow(/32/);
      weak.stop();
    } finally {
      if (saved === undefined) delete process.env.MMA_SERVICE_PRINCIPAL_SECRET;
      else process.env.MMA_SERVICE_PRINCIPAL_SECRET = saved;
    }
  });
});
