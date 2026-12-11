import { afterEach, describe, expect, it, vi } from "vitest";
import { OtelAdapter } from "../../src/modules/otel/adapter";
import { defaultOutputBus } from "../../src/output";

type Call = { url: string; body: string };

const origFetch = globalThis.fetch;

function stubFetch(fn: typeof fetch): void {
  (globalThis as unknown as { fetch: typeof fetch }).fetch = fn;
}

function makeAdapter(): OtelAdapter {
  return new OtelAdapter({
    enabled: true,
    endpoint: "https://collector:4318",
    serviceName: "mma",
  });
}

afterEach(() => {
  (globalThis as unknown as { fetch: typeof fetch }).fetch = origFetch;
  vi.restoreAllMocks();
});

describe("OtelAdapter: метрики", () => {
  it("агрегирует по name+labels, а не копит каждое событие", async () => {
    const calls: Call[] = [];
    stubFetch(async (url, init) => {
      calls.push({ url: String(url), body: String((init as { body: string }).body) });
      return new Response("{}", { status: 200 });
    });
    const adapter = makeAdapter();
    adapter.incMetric("llm.chats", 1, { result: "ok" });
    adapter.incMetric("llm.chats", 2, { result: "ok" });
    adapter.incMetric("llm.chats", 5, { result: "failed" });

    await adapter.flush();

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://collector:4318/v1/metrics");
    const body = JSON.parse(calls[0].body) as {
      resourceMetrics: Array<{
        scopeMetrics: Array<{
          metrics: Array<{
            name: string;
            sum: { dataPoints: Array<{ asDouble: number; attributes: Array<{ key: string; value: { stringValue: string } }> }> };
          }>;
        }>;
      }>;
    };
    const metrics = body.resourceMetrics[0].scopeMetrics[0].metrics;
    expect(metrics).toHaveLength(2);
    const ok = metrics.find((m) =>
      m.sum.dataPoints.some((p) => p.attributes.some((a) => a.value.stringValue === "ok")),
    )!;
    const failed = metrics.find((m) =>
      m.sum.dataPoints.some((p) => p.attributes.some((a) => a.value.stringValue === "failed")),
    )!;
    expect(ok.sum.dataPoints[0].asDouble).toBe(3);
    expect(failed.sum.dataPoints[0].asDouble).toBe(5);
  });

  it("flush очищает и спаны, и метрики: повторный flush ничего не шлёт", async () => {
    const calls: string[] = [];
    stubFetch(async (url) => {
      calls.push(String(url));
      return new Response("{}", { status: 200 });
    });
    const adapter = makeAdapter();
    const span = adapter.startSpan("llm.chat", { "gen_ai.request.model": "m" });
    await span.ended("ok", {});
    adapter.incMetric("tool.execute", 1, { tool: "read" });

    await adapter.flush();
    expect(calls).toContain("https://collector:4318/v1/traces");
    expect(calls).toContain("https://collector:4318/v1/metrics");

    calls.length = 0;
    await adapter.flush();
    expect(calls).toEqual([]);
  });

  it("отказ экспорта не молчит: degraded-лог в module:otel", async () => {
    stubFetch(async () => new Response("nope", { status: 503 }));
    const events: Array<{ source: string; text: string; data?: Record<string, unknown> }> = [];
    const off = defaultOutputBus.subscribe((ev) => {
      events.push({ source: ev.source, text: ev.text, data: ev.data });
    });
    try {
      const adapter = makeAdapter();
      adapter.incMetric("llm.chats", 1, { result: "ok" });
      await adapter.flush();
    } finally {
      off();
    }
    const degraded = events.find((e) => e.source === "module:otel");
    expect(degraded).toBeDefined();
    expect(degraded!.text).toContain("HTTP 503");
    expect(degraded!.data?.diagnostic).toBe(true);
  });
});
