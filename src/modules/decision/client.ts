// Клиент слоя решений: POST System One endpoint'а со state + картой вопросов.
import type { AppConfig } from "../../config/types";
import { errMsg } from "../../utils";
import { resolveDecisionEndpoint } from "./presets";
import {
  DecisionDisabledError,
  DecisionResponseError,
  type DecideRequest,
  type DecideResult,
  type DecisionAnswer,
} from "./types";

const DEFAULT_TIMEOUT_MS = 8000;
const DETAIL_CHARS = 300;

/** Швы для тестов: подменить fetch/таймаут/отмену. */
export interface DecideDeps {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function asStringMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (typeof raw === "string") out[key] = raw;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function asNumberMap(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, number> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    const num = asNumber(raw);
    if (num !== undefined) out[key] = num;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Приводит один ответ провайдера к общему виду (терпимо к форме). */
function normalizeAnswer(id: string, raw: unknown): DecisionAnswer {
  if (raw == null) return { id };
  if (typeof raw === "string") return { id, choice: raw };
  if (typeof raw === "number") return { id, score: raw };
  if (typeof raw !== "object" || Array.isArray(raw)) return { id };
  const rec = raw as Record<string, unknown>;
  const probabilities = asNumberMap(rec.probabilities);
  const legend = asStringMap(rec.legend);
  return {
    id,
    type: asString(rec.type),
    choice: asString(rec.choice),
    noul: asNumber(rec.noul),
    score: asNumber(rec.score),
    confidence: asNumber(rec.confidence),
    ...(probabilities ? { probabilities } : {}),
    ...(legend ? { legend } : {}),
  };
}

/** Достаёт `answers` из ответа; null — форма не распознана. */
function parseAnswers(data: unknown): Record<string, DecisionAnswer> | null {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const raw = (data as Record<string, unknown>).answers;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const answers: Record<string, DecisionAnswer> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    answers[id] = normalizeAnswer(id, value);
  }
  return Object.keys(answers).length > 0 ? answers : null;
}

function isAbort(err: unknown): boolean {
  return (
    (err instanceof Error && (err.name === "AbortError" || /abort|timeout/i.test(err.message))) ||
    false
  );
}

/**
 * Один запрос решения. При `decision.enabled !== true` сети нет — сразу
 * `DecisionDisabledError`. Не-2xx/битый JSON/пустой `answers` — ошибка ответа.
 */
export async function decide(
  config: AppConfig,
  request: DecideRequest,
  deps: DecideDeps = {},
): Promise<DecideResult> {
  const cfg = config.decision;
  if (cfg?.enabled !== true) throw new DecisionDisabledError();

  const endpoint = resolveDecisionEndpoint(cfg.provider, cfg.endpoint);
  const model = (cfg.model ?? "").trim();
  if (!endpoint) throw new DecisionResponseError("not-configured");
  if (!model) throw new DecisionResponseError("model-not-configured");

  const controller = new AbortController();
  const timeoutMs = deps.timeoutMs ?? cfg.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const forwardAbort = (): void => controller.abort();
  deps.signal?.addEventListener("abort", forwardAbort);

  const started = Date.now();
  try {
    const fetchImpl = deps.fetchImpl ?? fetch;
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const apiKey = (cfg.apiKey ?? "").trim();
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ model, state: request.state, questions: request.questions }),
      signal: controller.signal,
    });
    const text = await response.text();
    if (!response.ok) {
      throw new DecisionResponseError(
        `http-${response.status}`,
        response.status,
        text.replace(/\s+/g, " ").trim().slice(0, DETAIL_CHARS),
      );
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new DecisionResponseError("invalid-json", response.status);
    }
    const answers = parseAnswers(data);
    if (!answers) throw new DecisionResponseError("no-answers", response.status);
    return { answers, latencyMs: Date.now() - started };
  } catch (err) {
    if (err instanceof DecisionDisabledError || err instanceof DecisionResponseError) throw err;
    if (isAbort(err)) throw new DecisionResponseError("timeout");
    throw new DecisionResponseError("unreachable", undefined, errMsg(err).slice(0, DETAIL_CHARS));
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener("abort", forwardAbort);
  }
}
