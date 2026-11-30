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
/** Исход спекулятивного прогона: ошибка дойдёт до `evaluate`, не исчезнет. */
type AuditAttempt =
  | { ok: true; value: FinalAuditResult | null }
  | { ok: false; error: unknown };

export class AuditGate {
  /** Спекулятивный прогон, поднятый критиком (S17); вердикт применяет `evaluate`. */
  private pending: { promise: Promise<AuditAttempt>; started: number } | null = null;

  constructor(private readonly finalAudit: (() => Promise<FinalAuditResult | null>) | undefined) {}

  /** Оборачивает результат так, чтобы reject не стал unhandled rejection. */
  private attempt(run: () => Promise<FinalAuditResult | null>): Promise<AuditAttempt> {
    return Promise.resolve().then(run).then(
      (value) => ({ ok: true, value }),
      (error: unknown) => ({ ok: false, error }),
    );
  }

  /**
   * Стартует аудит заранее, пока критик ждёт LLM. Сам результат ещё НЕ применён:
   * решение критика обрабатывается раньше (порядок гейтов сохранён).
   */
  start(): void {
    if (this.pending) return;
    const run = this.finalAudit;
    if (!run) return;
    this.pending = { promise: this.attempt(run), started: Date.now() };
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
    const run = this.finalAudit;
    if (!run) return null;
    // Финальный аудит может гонять тесты и tsc — в ленте это не должно
    // выглядеть как зависший ход (A15): одна строка, только если реально ждём.
    const stopNotice = noticeAfter(AUDIT_SLOW_NOTICE_MS, () =>
      deps.onMeta?.(`\n${t("ui.audit_checking")}\n`, "progress"),
    );
    const pending = this.pending;
    this.pending = null;
    const started = pending?.started ?? Date.now();
    let audit: FinalAuditResult | null;
    try {
      const attempt = await (pending?.promise ?? this.attempt(run));
      if (!attempt.ok) throw attempt.error;
      audit = attempt.value;
    } finally {
      stopNotice();
    }
    const durationMs = Date.now() - started;
    if (!audit || audit.passed) {
      // INV-15: скип/кэш/неокончательный тест-прогон обязаны быть видны в
      // журнале даже при вердикте «принят» (спека 2026-10-30).
      if (audit?.testNote) {
        deps.slog.logAudit(
          audit.summary,
          deps.iteration,
          durationMs,
          audit.testNote,
          audit.typecheck ?? undefined,
        );
      }
      return { action: "pass" };
    }

    const { state, logger, contextManager } = deps;
    state.iterAuditRejection = true;
    logger.diagnostic("warn", `Final audit incomplete: ${audit.summary} (${durationMs}ms)`);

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
      durationMs,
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
