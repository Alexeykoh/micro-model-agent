import { describe, it, expect } from "vitest";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";
import {
  decide,
  probeDecision,
  DecisionDisabledError,
  DecisionResponseError,
} from "../../src/modules/decision";
import type { DecideRequest } from "../../src/modules/decision";

const REQUEST: DecideRequest = {
  state: "Customer wants a refund",
  questions: {
    route: {
      type: "choice",
      instructions: "Which team should handle this?",
      criteria: { billing: "Payments and invoices", support: "Refunds and exchanges" },
    },
  },
};

function config(): AppConfig {
  const cfg = structuredClone(DEFAULTS);
  cfg.decision = {
    enabled: true,
    provider: "opencode",
    endpoint: "",
    apiKey: "jv_test",
    model: "jev-1.14",
    timeoutMs: 5000,
    minConfidence: 0,
  };
  return cfg;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("decision client", () => {
  it("does not touch the network when disabled", async () => {
    const cfg = structuredClone(DEFAULTS);
    cfg.decision!.enabled = false;
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls++;
      return jsonResponse({ answers: {} });
    };
    await expect(decide(cfg, REQUEST, { fetchImpl })).rejects.toBeInstanceOf(DecisionDisabledError);
    expect(calls).toBe(0);
  });

  it("posts state + questions map to the provider preset with the bearer key", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchImpl: typeof fetch = async (input, init) => {
      seenUrl = String(input);
      seenInit = init;
      return jsonResponse({
        answers: {
          route: {
            type: "choice",
            choice: "billing",
            confidence: 0.93,
            probabilities: { billing: 0.93, support: 0.07 },
          },
        },
      });
    };

    const result = await decide(config(), REQUEST, { fetchImpl });
    expect(seenUrl).toBe("https://opencode.ai/inference/systemone/v1/systemone");
    const headers = (seenInit?.headers ?? {}) as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer jv_test");
    const body = JSON.parse(String(seenInit?.body));
    expect(body.model).toBe("jev-1.14");
    expect(body.state).toBe(REQUEST.state);
    expect(body.questions).toEqual(REQUEST.questions);
    expect(result.answers.route.choice).toBe("billing");
    expect(result.answers.route.confidence).toBe(0.93);
    expect(result.answers.route.probabilities).toEqual({ billing: 0.93, support: 0.07 });
  });

  it("lets an explicit endpoint override the preset", async () => {
    let seenUrl = "";
    const fetchImpl: typeof fetch = async (input) => {
      seenUrl = String(input);
      return jsonResponse({ answers: { route: { choice: "billing" } } });
    };
    const cfg = config();
    cfg.decision!.endpoint = "https://decision.example/v1/systemone";
    await decide(cfg, REQUEST, { fetchImpl });
    expect(seenUrl).toBe("https://decision.example/v1/systemone");
  });

  it("maps a non-2xx response to DecisionResponseError with status", async () => {
    const fetchImpl: typeof fetch = async () => new Response("invalid api key", { status: 401 });
    await expect(decide(config(), REQUEST, { fetchImpl })).rejects.toMatchObject({
      name: "DecisionResponseError",
      status: 401,
    });
  });

  it("rejects a response without answers", async () => {
    const fetchImpl: typeof fetch = async () => jsonResponse({ ok: true });
    await expect(decide(config(), REQUEST, { fetchImpl })).rejects.toBeInstanceOf(
      DecisionResponseError,
    );
  });

  it("times out via the internal abort controller", async () => {
    const fetchImpl: typeof fetch = (_input, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    const result = await probeDecision(config(), { fetchImpl, timeoutMs: 5 });
    expect(result.ok).toBe(false);
    expect(result.error).toBe("timeout");
  });

  it("probe sends a noul question and reports its probability", async () => {
    let body: Record<string, unknown> = {};
    const fetchImpl: typeof fetch = async (_input, init) => {
      body = JSON.parse(String(init?.body));
      return jsonResponse({ answers: { probe: { type: "noul", noul: 0.99 } } });
    };
    const result = await probeDecision(config(), { fetchImpl });
    expect(result.ok).toBe(true);
    expect(result.model).toBe("jev-1.14");
    expect(result.confidence).toBe(0.99);
    expect((body.questions as Record<string, unknown>).probe).toMatchObject({ type: "noul" });
  });
});
