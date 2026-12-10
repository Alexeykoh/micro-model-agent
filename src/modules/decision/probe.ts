// Дешёвая проба слоя решений: один Noul-вопрос.
import type { AppConfig } from "../../config/types";
import { decide, type DecideDeps } from "./client";
import {
  DecisionDisabledError,
  DecisionResponseError,
  type DecisionProbeResult,
} from "./types";

/** Короткая причина для UI/журнала (без тела ответа целиком). */
function describeError(err: unknown): string {
  if (err instanceof DecisionDisabledError) return "disabled";
  if (err instanceof DecisionResponseError) {
    const base = err.status ? `http-${err.status}` : err.message;
    return err.detail ? `${base}: ${err.detail.slice(0, 160)}` : base;
  }
  return err instanceof Error ? err.message.slice(0, 160) : "unknown";
}

/**
 * Пробует endpoint и модель из конфига. Fail-open: любая ошибка —
 * `{ok:false, error}` без исключения.
 */
export async function probeDecision(
  config: AppConfig,
  deps: DecideDeps = {},
): Promise<DecisionProbeResult> {
  const model = config.decision?.model;
  const started = Date.now();
  try {
    const result = await decide(
      config,
      {
        state: "ping",
        questions: {
          probe: { type: "noul", instructions: "Is this a health check?" },
        },
      },
      deps,
    );
    const answer = result.answers.probe;
    return {
      ok: true,
      latencyMs: result.latencyMs,
      model,
      // У noul отдельного confidence нет — сама вероятность и есть ответ.
      confidence: answer?.confidence ?? answer?.noul,
    };
  } catch (err) {
    return { ok: false, latencyMs: Date.now() - started, model, error: describeError(err) };
  }
}
