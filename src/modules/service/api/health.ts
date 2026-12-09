/** `GET /v1/health` (liveness) и `GET /v1/ready` (readiness). */
import type { IncomingMessage, ServerResponse } from "node:http";
import { readMmaVersion } from "../../../core/version";
import { PROTOCOL_VERSION } from "../../daemon/protocol";
import { preflightFromConfig } from "../../providers/preflight";
import { errMsg } from "../../../utils/error";
import { sendJson, sendProblem } from "../http/respond";
import { logServiceDiagnostic } from "../runtime/diagnostics";
import { problem } from "../runtime/problem";
import type { AgentServiceState } from "../state";

/** Кэш успешного результата readiness: живой LLM-запрос не на каждый запрос. */
const READY_CACHE_MS = 30_000;
/**
 * Таймаут readiness-пробы. Дефолтные 3 с у `preflightProvider` мало для
 * `opencode-go` на холодном reasoning-запросе: один таймаут давал ложный 503,
 * хотя chat-задачи в те же минуты выполнялись (telegram-digest, 2026-12-09).
 */
const READY_PROBE_TIMEOUT_MS = 8_000;
/**
 * `/v1/ready` — открытый путь: ограничиваем амфификацию по адресу клиента.
 * Бюджет тратится только на «холодную» пробу (cache miss), иначе мониторинг с
 * интервалом 1–2 с упирался в 429 при том, что LLM-вызов делался раз в 30 с.
 */
const READY_RATE_LIMIT = 6;
const READY_RATE_WINDOW_MS = 60_000;

type ProbeResult = { ok: boolean; reason: string };

/** Liveness: процесс жив (не проверяет провайдера). */
export function handleHealth(_req: IncomingMessage, res: ServerResponse): void {
  sendJson(res, 200, { status: "ok", version: readMmaVersion(), protocol: PROTOCOL_VERSION });
}

/** Readiness: конфиг загружен и активный провайдер отвечает на дешёвую пробу. */
export async function handleReady(
  req: IncomingMessage,
  res: ServerResponse,
  s: AgentServiceState,
): Promise<void> {
  // Свежий кэш не должен повторять сигнал на каждый опрос мониторинга.
  const cached = cachedReady(s);
  const retryAfterMs = cached ? 0 : consumeReadyBudget(s, req.socket.remoteAddress ?? "unknown");
  if (retryAfterMs > 0) {
    sendProblem(
      res,
      problem({
        type: "rateLimited",
        title: "readiness probe rate limit exceeded",
        status: 429,
        retriable: true,
        retryAfterMs,
      }),
    );
    return;
  }
  try {
    const r = await probeProvider(s);
    if (r.ok) {
      sendJson(res, 200, { status: "ready" });
      return;
    }
    // INV-15: «не готов» — не только 503 клиенту, но и след в `app.jsonl`.
    if (!cached) {
      logServiceDiagnostic(s, "provider_degraded", {
        source: "module:service",
        operation: "provider.health_probe",
        kind: "degraded",
        cause: r.reason,
        recoverable: true,
        detail: { readiness: "not_ready" },
      });
    }
    sendProblem(
      res,
      problem({
        type: "providerUnavailable",
        title: "provider not ready",
        status: 503,
        detail: r.reason,
        retriable: true,
        retryAfterMs: 5000,
      }),
    );
  } catch (err) {
    // Проба бросила — это тоже отказ проверить, а не «провайдер не настроен».
    if (!cached) {
      logServiceDiagnostic(s, "provider_degraded", {
        source: "module:service",
        operation: "provider.health_probe",
        kind: "failed",
        cause: errMsg(err),
        recoverable: true,
        detail: { readiness: "probe_failed" },
      });
    }
    sendProblem(
      res,
      problem({
        type: "providerUnavailable",
        title: "provider not ready",
        status: 503,
        detail: errMsg(err),
        retriable: true,
        retryAfterMs: 5000,
      }),
    );
  }
}

/** Свежий успешный кэш readiness (или null, если пора спросить провайдера). */
function cachedReady(s: AgentServiceState): ProbeResult | null {
  if (!s.readyCache?.result.ok) return null;
  return Date.now() - s.readyCache.at < READY_CACHE_MS ? s.readyCache.result : null;
}

/**
 * Провайдер-проба readiness. Кэшируется только успех: отказ не должен
 * «залипать» на 30 с после одного таймаута — следующий запрос обязан
 * перепроверить провайдера (rate-limit остаётся прежним).
 */
async function probeProvider(s: AgentServiceState): Promise<ProbeResult> {
  const now = Date.now();
  const cached = cachedReady(s);
  if (cached) return cached;
  const result = s.deps.preflight
    ? await s.deps.preflight()
    : await preflightFromConfig({ config: s.config, timeoutMs: READY_PROBE_TIMEOUT_MS });
  s.readyCache = result.ok ? { at: now, result } : undefined;
  return result;
}

/**
 * Списывает одну единицу бюджета `/v1/ready`; `>0` — лимит исчерпан
 * (значение — через сколько мс окно сбросится).
 */
function consumeReadyBudget(s: AgentServiceState, client: string): number {
  const now = Date.now();
  const entry = s.readyRate.get(client);
  if (!entry || entry.resetAt <= now) {
    s.readyRate.set(client, { count: 1, resetAt: now + READY_RATE_WINDOW_MS });
    return 0;
  }
  if (entry.count >= READY_RATE_LIMIT) return Math.max(1, entry.resetAt - now);
  entry.count += 1;
  return 0;
}
