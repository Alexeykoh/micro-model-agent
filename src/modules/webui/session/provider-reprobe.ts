/**
 * Повтор холодной пробы reasoning после хода (INV-R2/R7). Вынесено из
 * `turns.ts`, чтобы диспетчер оставался в бюджете 300 строк.
 */
import { causeOf, logDegraded, type DiagnosticLogger } from "../../../logger/diagnose";

interface ReprobeState {
  providerReasoning?: () => { needsReprobe?: boolean };
  refreshProviderCapabilities?: () => unknown;
  logger?: DiagnosticLogger;
}

/** Перезапускает пробу, если ход показал `needsReprobe`; отказ — в диагностику. */
export function reprobeProviderIfNeeded(s: ReprobeState): void {
  if (s.providerReasoning?.().needsReprobe !== true) return;
  const probe = s.refreshProviderCapabilities?.();
  if (!(probe instanceof Promise)) return;
  void probe.catch((err: unknown) =>
    logDegraded(s.logger, {
      source: "module:webui",
      operation: "webui.provider_reprobe",
      kind: "degraded",
      cause: causeOf(err),
    }),
  );
}
