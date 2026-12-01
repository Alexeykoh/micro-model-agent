/**
 * Сигналы сервиса (INV-15): доставка/готовность не должна выглядеть как успех.
 *
 * Внутри задачи сигнал идёт в `session.jsonl` (сессия-владелец хода) и, если
 * логгер процесса передан, дублируется в `app.jsonl`. Вне хода (readiness)
 * сессии нет — остаётся `app.jsonl` через `logSilent`.
 */
import type { Diagnostic, DiagnosticEvent } from "../../../output/types";
import type { AgentServiceState } from "../state";

/** Пишет сигнал сервиса; `sessionId` задан — ещё и в журнал этой сессии. */
export function logServiceDiagnostic(
  s: AgentServiceState,
  type: DiagnosticEvent,
  diag: Diagnostic,
  sessionId?: string,
): void {
  const manager = s.deps.sessionManager;
  if (sessionId && manager?.get(sessionId)) {
    try {
      manager.appendLog(
        {
          ts: new Date().toISOString(),
          type,
          source: diag.source,
          module: "service",
          operation: diag.operation,
          errorKind: diag.kind,
          cause: diag.cause,
          recoverable: diag.recoverable,
          content: diag.cause,
        },
        sessionId,
      );
    } catch {
      /* журнал — best-effort: недоставка сигнала не роняет задачу */
    }
  }
  s.deps.logger?.logSilent("warn", `${diag.operation}: ${diag.cause ?? ""}`, {
    source: diag.source,
    operation: diag.operation,
    kind: diag.kind,
    ...(diag.cause !== undefined ? { cause: diag.cause } : {}),
  });
}
