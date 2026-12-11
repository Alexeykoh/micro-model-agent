/**
 * Адаптер OpenTelemetry GenAI (P0 osservability 1/2,
 * спека `2026-11-09-otel-design.md`): единые имена атрибутов `gen_ai.*`
 * (Development, меняются только здесь) + связки по thread/session.
 * Без `otel.enabled` — no-op без fetch.
 */
import { fetchOutbound } from "../security/outbound-policy";
import { defaultOutputBus } from "../../output";

/** Атрибуты, общие для каждого спано (связка trace↔session). */
export type SpanAttributes = Record<string, string | number | boolean>;

/** Агрегированная метрика: сумма и число сэмплов по name+labels. */
interface MetricAggregate {
  name: string;
  labels: Record<string, string>;
  value: number;
  count: number;
  firstNs: number;
}

/** Спан завершён в стиле fail-open (описание статуса — причина). */
export interface SpanHandle {
  ended: (status: "ok" | "error", attrs?: SpanAttributes) => Promise<void>;
}

let idSeq = 0;
function genId(): string {
  return `${(Date.now() % 1_000_000).toString(36)}${(++idSeq).toString(36)}${Math.random().toString(36).slice(2, 8)}`;
}

const noSpan: SpanHandle = { ended: async () => {} };

export interface OtelAdapterConfig {
  enabled: boolean;
  endpoint: string;
  serviceName: string;
}

/** Адаптер (синглтон по процессу — спавны одноразовые, переконфиг не нужен). */
export class OtelAdapter {
  private threadId: string | undefined;
  private sessionId: string | undefined;
  private spans: Array<Record<string, unknown>> = [];
  private metrics = new Map<string, MetricAggregate>();

  constructor(private readonly cfg: OtelAdapterConfig) {}

  /** Задать связки потока для следующих спанов. */
  setThread(threadId?: string, sessionId?: string): void {
    this.threadId = threadId;
    this.sessionId = sessionId;
  }

  private link(): SpanAttributes {
    const out: SpanAttributes = {};
    if (this.threadId) out["mma.thread_id"] = this.threadId;
    if (this.sessionId) out["mma.session_id"] = this.sessionId;
    return out;
  }

  /**
   * Начать спан. `kind`: workflow|model|tool (семантика gen_ai.* — см. `ATTRS`).
   * При выключенном адаптере возвращает no-op (без fetch).
   */
  startSpan(kind: "agent.run" | "llm.chat" | "tool.call", attrs: SpanAttributes): SpanHandle {
    if (!this.cfg.enabled) return noSpan;
    const base: SpanAttributes = {
      ...this.link(),
      ...attrs,
    };
    const span: Record<string, unknown> = {
      id: genId(),
      kind,
      startNs: Date.now() * 1_000_000,
      attrs: base,
    };
    return {
      ended: async (status, endAttrs) => {
        span.attrs = { ...base, ...(endAttrs ?? {}), "gen_ai.status": status };
        span.endNs = Date.now() * 1_000_000;
        this.spans.push(span);
        if (this.spans.length >= 20) await this.flush();
      },
    };
  }

  /** Счётчик метрик: агрегация по `name` + labels (память не растёт с числом вызовов). */
  incMetric(name: string, value: number, labels: Record<string, string> = {}): void {
    if (!this.cfg.enabled) return;
    const key = metricKey(name, labels);
    const prev = this.metrics.get(key);
    if (prev) {
      prev.value += value;
      prev.count += 1;
      return;
    }
    this.metrics.set(key, { name, labels, value, count: 1, firstNs: Date.now() * 1_000_000 });
  }

  /** Финалка: OTLP JSON POST на `{endpoint}/v1/traces` и `/v1/metrics`; fail-open. */
  async flush(): Promise<void> {
    if (!this.cfg.enabled || !this.cfg.endpoint) return;
    // Снимок и очистка до отправки: отказ сети не копит буфер вечно.
    const spans = this.spans;
    const metrics = [...this.metrics.values()];
    this.spans = [];
    this.metrics.clear();
    if (spans.length > 0) await this.post("/v1/traces", buildSpansPayload(spans, this.cfg.serviceName));
    if (metrics.length > 0) {
      await this.post("/v1/metrics", buildMetricsPayload(metrics, this.cfg.serviceName));
    }
  }

  /** POST одного OTLP-пакета; сетевой отказ/не-2xx — диагностика + молчание. */
  private async post(path: string, payload: unknown): Promise<void> {
    const url = `${this.cfg.endpoint.replace(/\/$/, "")}${path}`;
    try {
      const res = await fetchOutbound(url, "module:otel", { operation: "otel.export" }, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(5_000),
      });
      if (res.ok) return;
      degrade(`OTLP ${path} export failed: HTTP ${res.status}`);
    } catch (err) {
      degrade(`OTLP ${path} export failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/** Ключ агрегации: имя + отсортированные пары labels. */
function metricKey(name: string, labels: Record<string, string>): string {
  const pairs = Object.entries(labels)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`);
  return `${name}\u0000${pairs.join("\u0000")}`;
}

/** Fail-open сигнал (INV-15): отказ экспорта виден в диагностике. */
function degrade(message: string): void {
  defaultOutputBus.log("warn", "module:otel", message, { diagnostic: true, persist: true });
}

/** OTLP JSON для спанов (не менять форму без нужды — тесты читают поля). */
function buildSpansPayload(spans: Array<Record<string, unknown>>, serviceName: string): unknown {
  return {
    resourceSpans: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: serviceName } }] },
        scopeSpans: [
          {
            scope: { name: "mma-otel" },
            spans: spans.map((s) => ({
              traceId: s.id,
              spanId: genId().slice(-16),
              name: String(s.kind),
              kind: 3,
              startTimeUnixNano: String(s.startNs),
              endTimeUnixNano: String((s as { endNs?: number }).endNs ?? s.startNs),
              attributes: Object.entries((s.attrs as Record<string, unknown>) ?? {}).map(
                ([key, value]) => ({ key, value: { stringValue: String(value) } }),
              ),
              status: { code: 1 },
            })),
          },
        ],
      },
    ],
  };
}

/** OTLP JSON sum-метрики: одна точка на агрегат. */
function buildMetricsPayload(metrics: MetricAggregate[], serviceName: string): unknown {
  const nowNs = String(Date.now() * 1_000_000);
  return {
    resourceMetrics: [
      {
        resource: { attributes: [{ key: "service.name", value: { stringValue: serviceName } }] },
        scopeMetrics: [
          {
            scope: { name: "mma-otel" },
            metrics: metrics.map((m) => ({
              name: m.name,
              sum: {
                aggregationTemporality: 2,
                isMonotonic: true,
                dataPoints: [
                  {
                    asDouble: m.value,
                    startTimeUnixNano: String(m.firstNs),
                    timeUnixNano: nowNs,
                    attributes: Object.entries(m.labels).map(([key, value]) => ({
                      key,
                      value: { stringValue: value },
                    })),
                  },
                ],
              },
            })),
          },
        ],
      },
    ],
  };
}

/** Дефолтный именованный адаптер (переконфигурируется при создании). */
let instance: OtelAdapter | null = null;

export function createOtelAdapter(cfg: OtelAdapterConfig): OtelAdapter {
  instance = new OtelAdapter(cfg);
  return instance;
}

export function getOtelAdapter(): OtelAdapter {
  if (!instance) instance = new OtelAdapter({ enabled: false, endpoint: "", serviceName: "mma" });
  return instance;
}
