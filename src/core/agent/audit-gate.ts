/** Финальный аудит ответа: принят, отклонён или повторы исчерпаны. */
import { t } from "../../i18n/index";
import type { Logger } from "../../logger/app-logger";
import type { ContextManager } from "../../core/context/manager";
import type { SessionLogger } from "../session-logger";
import type { OnMeta } from "../types";
import { MAX_AUDIT_RETRIES } from "./constants";
import { announceRetract, auditRetractInfo } from "./draft-retract";
import { noticeAfter } from "./slow-notice";
import { AUDIT_SLOW_NOTICE_MS } from "../../config/timeouts";
import type { LoopState } from "./loop-state";
import type { AuditEffects, PreparedAudit } from "../../modules/execution/final-audit";

/** Результат финального аудита: покрытие плана и недостающие файлы. */
export interface FinalAuditResult {
  passed: boolean;
  done: number;
  total: number;
  pendingSteps: string[];
  missingFiles: string[];
  summary: string;
  /** Пометка тестового прогона (скип/inconclusive/кэш) для `session.jsonl`. */
  testNote?: string | null;
  /** Статус проектного typecheck с причиной и длительностью (INV-15). */
  typecheck?: {
    status: "ok" | "error" | "inconclusive";
    reason?: string;
    durationMs: number;
  } | null;
}

/** Вердикт аудита: принять ответ, переспросить или завершить неуспехом. */
export type AuditVerdict =
  /** Ответ принят — цикл завершается успехом. */
  | { action: "pass" }
  /** Аудит отклонил ответ — цикл делает continue (переспрос с контекстом). */
  | { action: "reject" }
  /** Повторы аудита исчерпаны — цикл завершается неуспехом. */
  | { action: "exhausted"; summary: string };

/** Зависимости вентиля аудита: состояние цикла, логгеры, контекст. */
export interface AuditGateDeps {
  state: LoopState;
  iteration: number;
  maxIterations: number;
  logger: Logger;
  contextManager: ContextManager;
  slog: SessionLogger;
  /**
   * Мета-канал для `retract`: reject отклоняет уже отстримленный черновик,
   * потребители убирают его до переответа (иначе дубль в ленте).
   */
  onMeta?: OnMeta;
}

/**
 * Финальный аудит-вентиль: проверяет, что текстовый ответ действительно
 * выполнил задачу (при активном плане/скрипте), прежде чем принять его.
 *
 * Отклонение переспрашивает модель через <system-summary> и взводит
 * suppressRepetitionRetry — повторный ответ на выполненную задачу
 * естественно "повторяющийся" и не должен жечь бюджет халлюцинаций.
 * Исчерпание повторов (MAX_AUDIT_RETRIES или упор в лимит итераций)
 * переводит цикл в состояние auditFailed → success:false.
 */
/**
 * Read-only подготовка аудита (S17): `prepare` не мутирует план и skip-бюджет,
 * `commit` применяет накопленные эффекты, когда вердикт принят.
 */
export interface AuditSpeculation {
  prepare: () => Promise<PreparedAudit>;
  commit: (effects: AuditEffects) => void;
}

/** Исход прогона: ошибка дойдёт до `evaluate`, не исчезнет. */
type AuditAttempt = { ok: true; value: PreparedAudit } | { ok: false; error: unknown };

interface AttemptHandle {
  promise: Promise<AuditAttempt>;
  /** Момент фактического завершения работы — база для честного work-тайминга. */
  finished: { at?: number };
}

export class AuditGate {
  /** Спекулятивный прогон, поднятый критиком (S17); вердикт применяет `evaluate`. */
  private pending: { handle: AttemptHandle; started: number } | null = null;

  constructor(
    private readonly finalAudit: (() => Promise<FinalAuditResult | null>) | undefined,
    private readonly speculation?: AuditSpeculation,
  ) {}

  /** Read-only prepare, а при отсутствии шва — обёртка над старым inline-путем. */
  private prepareRun(): (() => Promise<PreparedAudit>) | undefined {
    if (this.speculation) return this.speculation.prepare;
    const run = this.finalAudit;
    if (!run) return undefined;
    return async () => ({ result: await run(), effects: { target: null, updates: [] } });
  }

  /** Оборачивает результат так, чтобы reject не стал unhandled rejection. */
  private attempt(run: () => Promise<PreparedAudit>): AttemptHandle {
    const finished: { at?: number } = {};
    const promise: Promise<AuditAttempt> = Promise.resolve().then(run).then(
      (value) => {
        finished.at = Date.now();
        return { ok: true, value };
      },
      (error: unknown) => {
        finished.at = Date.now();
        return { ok: false, error };
      },
    );
    return { promise, finished };
  }

  /**
   * Стартует аудит заранее, пока критик ждёт LLM. Сам результат ещё НЕ применён:
   * решение критика обрабатывается раньше (порядок гейтов сохранён).
   */
  start(): void {
    if (this.pending) return;
    const prepare = this.prepareRun();
    if (!prepare) return;
    this.pending = { handle: this.attempt(prepare), started: Date.now() };
  }

  /** Отбрасывает спекулятивный результат: критик решил переспросить модель. */
  discard(): void {
    this.pending = null;
  }

  /**
   * Оценивает ответ через финальный аудит.
   * @param deps состояние цикла и окружение; @returns вердикт либо null (аудит не настроен).
   */
  async evaluate(deps: AuditGateDeps): Promise<AuditVerdict | null> {
    const prepare = this.prepareRun();
    if (!prepare) return null;
    // Финальный аудит может гонять тесты и tsc — в ленте это не должно
    // выглядеть как зависший ход (A15): одна строка, только если реально ждём.
    const stopNotice = noticeAfter(AUDIT_SLOW_NOTICE_MS, () =>
      deps.onMeta?.(`\n${t("ui.audit_checking")}\n`, "progress"),
    );
    const pending = this.pending;
    this.pending = null;
    const handle = pending?.handle ?? this.attempt(prepare);
    const started = pending?.started ?? Date.now();
    const evaluateAt = Date.now();
    let audit: FinalAuditResult | null = null;
    let workMs = 0;
    let waitMs = 0;
    try {
      const attempt = await handle.promise;
      if (!attempt.ok) throw attempt.error;
      const prepared = attempt.value;
      audit = prepared.result;
      // Вердикт принят — только теперь применяем отложенные мутации плана.
      if (pending && this.speculation) this.speculation.commit(prepared.effects);
    } finally {
      stopNotice();
      // work — реальная работа аудита; wait — блокировка после решения критика.
      // Не смешиваем их: ожидание критика не должно приписываться аудиту (S17).
      workMs = (handle.finished.at ?? Date.now()) - started;
      waitMs = Date.now() - evaluateAt;
      deps.logger.diagnostic(
        "info",
        `audit timing: work=${workMs}ms wait=${waitMs}ms mode=${pending ? "speculative" : "inline"}`,
      );
    }
    if (!audit || audit.passed) {
      // INV-15: скип/кэш/неокончательный тест-прогон обязаны быть видны в
      // журнале даже при вердикте «принят» (спека 2026-10-30).
      if (audit?.testNote) {
        deps.slog.logAudit(
          audit.summary,
          deps.iteration,
          workMs,
          audit.testNote,
          audit.typecheck ?? undefined,
        );
      }
      return { action: "pass" };
    }

    const { state, logger, contextManager } = deps;
    state.iterAuditRejection = true;
    logger.diagnostic("warn", `Final audit incomplete: ${audit.summary} (${workMs}ms)`);

    const steps = audit.pendingSteps.slice(0, 5).join("; ") || "—";
    contextManager.addMessage({
      role: "user",
      content: `<system-summary>${t("exec.audit_incomplete", {
        summary: audit.summary,
        steps,
      })}</system-summary>`,
    });
    deps.slog.logAudit(
      audit.summary,
      deps.iteration,
      workMs,
      audit.testNote ?? undefined,
      audit.typecheck ?? undefined,
    );

    state.auditRetries++;
    state.lastAuditSummary = audit.summary;

    if (state.auditRetries >= MAX_AUDIT_RETRIES || deps.iteration >= deps.maxIterations - 1) {
      logger.diagnostic(
        "warn",
        `Final audit still incomplete after ${state.auditRetries} retries — reporting failure`,
      );
      state.auditFailed = true;
      return { action: "exhausted", summary: audit.summary };
    }

    // Следующий текстовый ответ — принудительный повтор уже выполненной
    // задачи: разрешаем одну повторность без халлюцинационного повтора.
    state.suppressRepetitionRetry = true;
    // Черновик уже в ленте — убираем до переответа, иначе дубль.
    announceRetract(deps.onMeta, auditRetractInfo(audit.summary, deps.iteration), deps.slog);
    return { action: "reject" };
  }
}
