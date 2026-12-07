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
import { type AuditEffects, type PreparedAudit } from "../../modules/execution/final-audit";
import { withGoalEvidence, type GoalEvidence } from "../../modules/execution/goal-audit";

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
export class AuditGate {
  /** Спекулятивный прогон текущей фазы; эффекты применяются только в `evaluate`. */
  private pending: { handle: AttemptHandle; started: number; generation: number } | null = null;
  /** Очередь прогонов: новый аудит не стартует, пока предыдущий не завершился. */
  private queue: Promise<void> = Promise.resolve();
  /** Ключ отмены: `discard()` делает спекулятивный прогон неактуальным. */
  private generation = 0;
  /** Рабочее время последнего аудита — одна семантика для gate_timing и логов. */
  private lastWork = 0;

  constructor(
    private readonly finalAudit: (() => Promise<FinalAuditResult | null>) | undefined,
    private readonly speculation?: AuditSpeculation,
    private readonly goalEvidence?: () => GoalEvidence | undefined,
  ) {}

  /** Полное время работы аудита без ожидания критика (для `gate_timing.gates.audit`). */
  lastWorkMs(): number {
    return this.lastWork;
  }

  /** Сериализует прогоны: два аудита не гоняют тесты/tsc одновременно. */
  private enqueue(run: () => Promise<void>): Promise<void> {
    const next = this.queue.then(run, run);
    // Ошибку увидит `evaluate()` через await queue; молчаливого catch нет.
    this.queue = next;
    return next;
  }

  /** Read-only prepare, а при отсутствии шва — обёртка над старым inline-путем. */
  private prepareRun(): (() => Promise<PreparedAudit>) | undefined {
    const withEvidence = (prepared: PreparedAudit): PreparedAudit => ({
      ...prepared,
      result: prepared.result ? withGoalEvidence(prepared.result, this.goalEvidence?.()) : null,
    });
    if (this.speculation) {
      const prepare = this.speculation.prepare;
      return async () => withEvidence(await prepare());
    }
    const run = this.finalAudit;
    if (!run) return undefined;
    return async () => withEvidence({ result: await run(), effects: { target: null, updates: [] } });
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
    const generation = this.generation;
    void this.enqueue(async () => {
      // discard() мог отменить прогон, пока он ждал очереди: не стартуем его.
      if (generation !== this.generation) return;
      const handle = this.attempt(prepare);
      this.pending = { handle, started: Date.now(), generation };
      await handle.promise;
    });
  }

  /** Отбрасывает спекулятивный результат: критик решил переспросить модель. */
  discard(): void {
    this.generation++;
    this.pending = null;
  }

  /**
   * Оценивает ответ через финальный аудит.
   * @param deps состояние цикла и окружение; @returns вердикт либо null (аудит не настроен).
   */
  async evaluate(deps: AuditGateDeps): Promise<AuditVerdict | null> {
    const prepare = this.prepareRun();
    if (!prepare) return null;
    const speculation = this.speculation;
    const generation = this.generation;
    // Финальный аудит может гонять тесты и tsc — в ленте это не должно
    // выглядеть как зависший ход (A15): одна строка, только если реально ждём.
    const stopNotice = noticeAfter(AUDIT_SLOW_NOTICE_MS, () =>
      deps.onMeta?.(`\n${t("ui.audit_checking")}\n`, "progress"),
    );
    // Ждём предыдущий (в т.ч. отменённый) прогон: два аудита не делят test-cache.
    await this.queue;
    const queued = this.pending;
    this.pending = null;
    const mode = queued && queued.generation === generation ? "speculative" : "inline";
    let handle: AttemptHandle;
    let started: number;
    if (queued && queued.generation === generation) {
      handle = queued.handle;
      started = queued.started;
    } else {
      const holder: { handle?: AttemptHandle; started?: number } = {};
      await this.enqueue(async () => {
        holder.handle = this.attempt(prepare);
        holder.started = Date.now();
        await holder.handle.promise;
      });
      if (!holder.handle || holder.started === undefined) return null;
      handle = holder.handle;
      started = holder.started;
    }
    const evaluateAt = Date.now();
    let audit: FinalAuditResult | null = null;
    let skippedReason: string | undefined;
    let workMs = 0;
    let waitMs = 0;
    try {
      const attempt = await handle.promise;
      if (!attempt.ok) throw attempt.error;
      const prepared = attempt.value;
      audit = prepared.result;
      skippedReason = prepared.skippedReason;
      // Коммитим при ЛЮБОМ принятом вердикте, включая inline без start():
      // критик мог выключиться, сделать fastpath/skip/stall или отменить прогон.
      if (speculation && generation === this.generation) speculation.commit(prepared.effects);
    } finally {
      stopNotice();
      // work — чистое время аудита; wait — ожидание внутри gate_timing.
      workMs = (handle.finished.at ?? Date.now()) - started;
      waitMs = Date.now() - evaluateAt;
      this.lastWork = workMs;
      deps.logger.diagnostic(
        "info",
        `audit timing: work=${workMs}ms wait=${waitMs}ms mode=${mode}`,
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
      // INV-15: пропуск аудита — исход, а не отсутствие проверки.
      if (!audit && skippedReason) {
        deps.slog.logAudit(
          t("exec.audit_skipped", { reason: skippedReason }),
          deps.iteration,
          workMs,
          undefined,
          undefined,
          "skipped",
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
