// Стартовое восстановление плана: per-session слот — единственный источник
// правды, глобальный `.mma/plans/active.json` остаётся legacy-зеркалом.
import type { Diagnostic } from "../../output/types";
import { errMsg } from "../../utils";

/** Срез `ExecutionModule`, нужный восстановлению плана (структурный шов). */
export interface StartupPlanExec {
  getStore(): { loadSessionActive(id: string): unknown };
  restorePlan(): void;
  switchSession(id: string | null): void;
}

/** Сессия, активная на старте процесса. */
export interface StartupSession {
  id: string | null;
  /** История сессии на диске. 0 — автосозданная/пустая сессия. */
  messageCount: number;
}

/** Сигнал «план не восстановлен» (INV-15): один домен, место — операция. */
function reportRestoreFailure(onDiagnostic: ((d: Diagnostic) => void) | undefined, err: unknown): void {
  onDiagnostic?.({
    source: "core",
    operation: "plan.restore_startup",
    kind: "degraded",
    cause: errMsg(err),
    recoverable: true,
  });
}

/** Есть ли у сессии собственный слот плана (не роняя старт на битом id). */
function hasSessionSlot(
  execModule: Pick<StartupPlanExec, "getStore">,
  sessionId: string,
  onDiagnostic?: (d: Diagnostic) => void,
): boolean {
  try {
    return execModule.getStore().loadSessionActive(sessionId) !== null;
  } catch (err) {
    reportRestoreFailure(onDiagnostic, err);
    return false;
  }
}

/**
 * Поднимает план стартовой сессии.
 *
 * Активная сессия грузит СВОЙ слот через `switchSession`. Глобальный
 * `active.json` (legacy, до per-session слотов в 0.59) усыновляется только
 * возобновлённой сессией с историей и только если своего слота у неё нет.
 *
 * Свежая (автосозданная при старте) сессия не наследует чужой план: раньше
 * безусловный `restorePlan()` + усыновление в `switchSession` записывали
 * старый `active.json` в слот новой сессии — план «просачивался» в новый чат
 * и переживал перезапуск.
 */
export function restoreStartupPlan(
  execModule: StartupPlanExec,
  session: StartupSession,
  onDiagnostic?: (d: Diagnostic) => void,
): void {
  if (!session.id) {
    try {
      execModule.switchSession(null);
    } catch (err) {
      reportRestoreFailure(onDiagnostic, err);
    }
    return;
  }
  // >1, а не >0: у свежего чата к моменту старта уже есть первое сообщение,
  // но своей истории ещё нет; иначе он усыновляет чужой legacy-план.
  if (session.messageCount > 1 && !hasSessionSlot(execModule, session.id, onDiagnostic)) {
    try {
      execModule.restorePlan();
    } catch (err) {
      reportRestoreFailure(onDiagnostic, err);
    }
  }
  try {
    execModule.switchSession(session.id);
  } catch (err) {
    reportRestoreFailure(onDiagnostic, err);
  }
}

/** Источник активной сессии для старта (SessionManager в bootstrap). */
export interface ActiveSessionSource {
  getActive(): string | null;
  getActiveMeta(): { messageCount: number } | null;
}

/**
 * Fail-open обёртка над `restoreStartupPlan`: старт не должен падать из-за
 * битого слота/меты — тогда трекер просто остаётся пустым, но с сигналом
 * `module_degraded` (`plan.restore_startup`) и причиной.
 */
export function restoreStartupPlanFrom(
  execModule: StartupPlanExec,
  sessions: ActiveSessionSource,
  onDiagnostic?: (d: Diagnostic) => void,
): void {
  try {
    const id = sessions.getActive();
    const messageCount = id ? (sessions.getActiveMeta()?.messageCount ?? 0) : 0;
    restoreStartupPlan(execModule, { id, messageCount }, onDiagnostic);
  } catch (err) {
    // fail-open: без сессии/слота трекер остаётся пустым — с записью причины.
    reportRestoreFailure(onDiagnostic, err);
  }
}
