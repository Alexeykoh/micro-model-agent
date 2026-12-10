import { describe, it, expect, afterEach } from "vitest";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";
import { jevDecideTool } from "../../src/tools/jev-decide";
import type { ToolContext } from "../../src/tools/types";

function config(enabled: boolean): AppConfig {
  const cfg = structuredClone(DEFAULTS);
  cfg.decision = {
    enabled,
    provider: "opencode",
    endpoint: "",
    apiKey: "",
    model: "jev-1.13-free",
    timeoutMs: 8000,
    minConfidence: 0,
  };
  return cfg;
}

function ctx(cfg: AppConfig): ToolContext {
  return {
    config: cfg,
    baseDir: process.cwd(),
    logger: { info() {}, error() {}, warn() {}, debug() {} },
  } as unknown as ToolContext;
}

const ARGS = {
  state: "My order arrived late and the item is damaged. I want a refund.",
  questions: {
    department: {
      type: "choice",
      instructions: "Which team should handle this?",
      criteria: { returns: "Refunds", shipping: "Delivery", billing: "Payments" },
    },
    urgency: { type: "noul", instructions: "Is it urgent?" },
    frustration: {
      type: "score",
      instructions: "How frustrated?",
      criteria: ["Calm", "Frustrated", "Very angry"],
    },
  },
};

const ANSWERS = {
  answers: {
    department: { type: "choice", choice: "returns", confidence: 0.99, probabilities: { returns: 0.99 } },
    urgency: { type: "noul", noul: 0.74 },
    frustration: { type: "score", score: 1.02, confidence: 0.97, legend: { "1": "Frustrated" } },
  },
};

let originalFetch: typeof fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetch(body: unknown, status = 200): void {
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch;
}

describe("jev_decide tool", () => {
  it("refuses to call the network when the layer is disabled", async () => {
    let calls = 0;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const result = await jevDecideTool.handler(ctx(config(false)), ARGS);
    expect(result.success).toBe(false);
    expect(result.errorMeta?.code).toBe("decision_disabled");
    expect(calls).toBe(0);
  });

  it("returns a compact typed answer, not JSON", async () => {
    stubFetch(ANSWERS);
    const result = await jevDecideTool.handler(ctx(config(true)), ARGS);
    expect(result.success).toBe(true);
    expect(result.output).toContain("system one · jev-1.13-free");
    expect(result.output).toContain("department: returns (confidence 0.99)");
    expect(result.output).toContain("urgency: 0.74");
    expect(result.output).toContain("frustration: 1.02 — Frustrated (confidence 0.97)");
    expect(result.output).not.toContain('"answers"');
    expect(result.data?.model).toBe("jev-1.13-free");
  });

  it("rejects malformed questions before any request", async () => {
    let calls = 0;
    originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      calls++;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const bad = { state: "x", questions: { route: { type: "choice", criteria: {} } } };
    const result = await jevDecideTool.handler(ctx(config(true)), bad);
    expect(result.success).toBe(false);
    expect(result.output).toContain("needs criteria");
    expect(calls).toBe(0);
  });

  it("maps an HTTP failure to a retryable=false error with a hint", async () => {
    stubFetch({ error: { message: "This model is not available" } }, 403);
    const result = await jevDecideTool.handler(ctx(config(true)), ARGS);
    expect(result.success).toBe(false);
    expect(result.errorMeta?.code).toBe("decision_request");
    expect(result.errorMeta?.retryable).toBe(false);
    expect(result.output).toContain("http-403");
  });
});
