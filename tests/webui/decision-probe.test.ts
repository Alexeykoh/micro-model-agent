import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";
import { createWebUiState, type WebUiState } from "../../src/modules/webui/state";
import { resetSetupProbeRateLimit } from "../../src/runtime/setup-policy";
import { withServer, postJson } from "../helpers/webui-server";

const ENDPOINT = "";

/** Живое состояние веба с включённым/выключенным слоем решений. */
function state(enabled: boolean, endpoint = ENDPOINT): WebUiState {
  const s = createWebUiState();
  s.config = structuredClone(DEFAULTS) as AppConfig;
  s.config.decision = {
    enabled,
    provider: "opencode",
    endpoint,
    apiKey: "jv_test",
    model: "jev-1.14",
    timeoutMs: 5000,
    minConfidence: 0,
  };
  s.saveConfig = () => {};
  return s;
}

function answerOk(): void {
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ answers: { probe: { type: "noul", noul: 0.97 } } }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as unknown as typeof fetch;
}

let originalFetch: typeof fetch;
beforeEach(() => {
  resetSetupProbeRateLimit();
  originalFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("POST /api/decision/test", () => {
  it("is a no-op when the layer is disabled", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const s = state(false);
    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/decision/test", {});
      expect(res.status).toBe(200);
      expect(res.json.ok).toBe(false);
      expect(res.json.error).toBe("disabled");
    });
    expect(calls).toBe(0);
  });

  it("probes the configured endpoint and reports model + latency", async () => {
    answerOk({});
    const s = state(true);
    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/decision/test", {});
      expect(res.status).toBe(200);
      expect(res.json.ok).toBe(true);
      expect(res.json.model).toBe("jev-1.14");
      expect(typeof res.json.latencyMs).toBe("number");
      expect(res.json.confidence).toBe(0.97);
    });
  });

  it("rejects an invalid endpoint before any network call", async () => {
    let calls = 0;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("{}", { status: 200 });
    }) as unknown as typeof fetch;
    const s = state(true, "not a url");
    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/decision/test", {});
      expect(res.status).toBe(400);
      expect(res.json.error).toBe("invalid-base-url");
    });
    expect(calls).toBe(0);
  });

  it("rate-limits repeated probes", async () => {
    const s = state(false);
    await withServer(s, async (base) => {
      for (let i = 0; i < 10; i++) {
        const res = await postJson(base, "/api/decision/test", {});
        expect(res.status).toBe(200);
      }
      const blocked = await postJson(base, "/api/decision/test", {});
      expect(blocked.status).toBe(429);
      expect(blocked.json.error).toBe("rate_limited");
    });
  });
});

describe("POST /api/config decision.enabled", () => {
  it("runs one probe on enable and returns decisionProbe (fail-open)", async () => {
    answerOk({});
    const s = state(false);
    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/config", { key: "decision.enabled", value: true });
      expect(res.status).toBe(200);
      expect(res.json.ok).toBe(true);
      expect(s.config?.decision?.enabled).toBe(true);
      const probe = res.json.decisionProbe as Record<string, unknown>;
      expect(probe.ok).toBe(true);
      expect(probe.model).toBe("jev-1.14");
    });
  });

  it("keeps the value when the probe fails (fail-open)", async () => {
    globalThis.fetch = (async () =>
      new Response("no key", { status: 401 })) as unknown as typeof fetch;
    const s = state(false);
    await withServer(s, async (base) => {
      const res = await postJson(base, "/api/config", { key: "decision.enabled", value: true });
      expect(res.status).toBe(200);
      expect(res.json.ok).toBe(true);
      expect(s.config?.decision?.enabled).toBe(true);
      const probe = res.json.decisionProbe as Record<string, unknown>;
      expect(probe.ok).toBe(false);
      expect(String(probe.error)).toContain("http-401");
    });
  });
});
