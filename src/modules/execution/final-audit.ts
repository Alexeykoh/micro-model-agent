/**
 * Финальный аудит исполнения (`execution/module.ts`, INV-23): evidence-based
 * автозакрытие пендинг-шагов с деливераблами на диске и сам аудит плана
 * (файлы/тесты/tsc/пендинги). Вынесено из класса `ExecutionModule`.
 */
import { readFileSync } from "fs";
import { t } from "../../i18n/index";
import { extractFileLikeTokens, stripUrls } from "../../core/hallucination/js-identifiers";
import { findExistingFile } from "./auditor";
import { recheckStaleTypecheck } from "./final-typecheck-gate";
import { provablyStale } from "./step-advance";
import type { Auditor } from "./auditor";
import type { TypecheckResult } from "./audit-runners";
import type { PlanTracker } from "./tracker";
import type { PlanStore } from "./plan-store";
import type { Plan, PlanStep } from "./planner";
import { needsBehaviorEvidence, parseCheck } from "./plan-checks";

/** Результат финального аудита. */
export interface FinalAuditResult {
  passed: boolean;
  done: number;
  total: number;
  pendingSteps: string[];
  missingFiles: string[];
  summary: string;
  /** Пометка тестового прогона (скип/inconclusive/кэш) для лога, либо null. */
  testNote?: string | null;
  /** Статус проектного typecheck с причиной и длительностью (INV-15). */
  typecheck?: TypecheckResult | null;
  /** Улика о цели (H05) — только данные, не вердикт (INV-22). */
  goalEvidence?: import("./goal-audit").GoalEvidence;
}

/**
 * Отложенные мутации аудита (S17): спекулятивный прогон только читает состояние
 * и накапливает эффекты. Применять их можно только когда вердикт аудита реально
 * принят — после решения критика.
 */
export interface AuditEffects {
  /** Какой план писать: активный трекер или последний завершённый. */
  target: "active" | "completed" | null;
  /** Шаги, которые evidence-based автозакрытие предложило закрыть. */
  updates: Array<{
    id: number;
    /** Снимок исходного состояния — защита от re-plan между prepare и commit. */
    from: { status: PlanStep["status"]; note?: string };
    status: PlanStep["status"];
    note?: string;
  }>;
  /** Новое значение skip-бюджета, если спекулятивный прогон его списывал. */
  skipRemaining?: number;
}

/** Результат prepare-фазы: вердикт плюс ещё не применённые эффекты. */
export interface PreparedAudit {
  result: FinalAuditResult | null;
  effects: AuditEffects;
  /** Аудит осознанно не выполнялся — причина для `audit` со `status:"skipped"`. */
  skippedReason?: string;
}

function noEffects(): AuditEffects {
  return { target: null, updates: [] };
}

/** Копия плана для read-only фазы: аудит видит автозакрытие, живой план — нет. */
function cloneForAudit(plan: Plan): Plan {
  return {
    ...plan,
    steps: plan.steps.map((step) => ({
      ...step,
      ...(step.subtasks ? { subtasks: step.subtasks.map((sub) => ({ ...sub })) } : {}),
    })),
  };
}

function collectUpdates(before: Plan, after: Plan): AuditEffects["updates"] {
  return after.steps.flatMap((step, i) => {
    const prev = before.steps[i];
    if (!prev || (prev.status === step.status && prev.note === step.note)) return [];
    return [
      { id: step.id, from: { status: prev.status, note: prev.note }, status: step.status, note: step.note },
    ];
  });
}

/** Мутабельный вид `ExecutionModule`, которым владеет финальный аудит. */
export interface FinalAuditHost {
  baseDir: string;
  tracker: PlanTracker | null;
  completedPlan: Plan | null;
  auditor: Auditor;
  store: PlanStore;
  auditSkipsRemaining: number;
  /** За текущий ход были успешные файловые мутации (бюджет тест-прогона). */
  mutatedThisTurn: boolean;
  /** Не пустой там, где turn были файловые мутации (ошибка типов = не готово). */
  typecheckFailures: ReadonlyMap<string, string>;
  /** Тестовый шов: подмена реального проектного typecheck в финальном гейте. */
  typecheckRunner?: (root: string) => Promise<TypecheckResult>;
  setAuditSkipsRemaining(n: number): void;
  flushSessionPlan(): void;
}

/**
 * Evidence-based автозакрытие пендинг шагов с deliverables на диске. Стандарт
 * ТОТ ЖЕ, что аудитор применяет к done-шагам: каждый файлоподобный токен
 * описания резолвится в существующий (непустой для create) файл.
 */
export function autoCloseEvidenceSteps(d: FinalAuditHost, plan: Plan): number {
  let closed = 0;
  for (const step of plan.steps) {
    if (step.status === "done" || step.status === "skipped") continue;
    // AQC-2: шаг с `file-modified:` закрывается только явным `plan_step done`
    // через verifyCheckContract с хэшем — автозакрытие по существованию файла
    // обходит проверку содержимого.
    if (step.check && parseCheck(step.check)?.kind === "file-modified") continue;
    // Поведенческий шаг не закрывается по файлам: нужен реальный прогон,
    // а не существование деливерабла (сессия ses_mwmeoln9).
    if (needsBehaviorEvidence(step)) continue;
    const tokens = extractFileLikeTokens(stripUrls(step.description));
    if (tokens.length === 0) continue;
    const resolved = tokens.map((f) => findExistingFile(d.baseDir, f));

    if (step.kind === "delete") {
      // Delete-шаг закрыт, только если каждая именованная цель ОТСУТСТВУЕТ.
      if (resolved.some((r) => r !== null)) continue;
    } else {
      // create: каждая цель существует И непуста.
      if (resolved.some((r) => r === null)) continue;
      const empty = resolved.some((r) => {
        try {
          return readFileSync(r!, "utf-8").trim().length < 10;
        } catch {
          return false; // unreadable — fall back to existence
        }
      });
      if (empty) continue;
      // Vacuous-truth guard: пендинг-шаг по доказанно старым файлам не закрываем.
      if (provablyStale(resolved, Date.parse(plan.createdAt))) continue;
    }

    step.status = "done";
    step.note = `auto-closed by final audit: ${
      step.kind === "delete" ? "all named files removed" : "all named files exist with content"
    } (${tokens.join(", ")})`;
    closed++;
  }
  return closed;
}

/**
 * Сводка не должна противоречить `passed`: если есть неподтверждённые шаги,
 * `summary` обязан это говорить (и перечислять причины), а не печатать
 * «[✓] Задача выполнена» рядом с «проверка не пройдена» (дефект C).
 */
function summaryWithPending(
  done: number,
  total: number,
  pendingSteps: string[],
  fallback: string,
): string {
  if (pendingSteps.length === 0) return fallback;
  const head = t("exec.audit_pending", { done: String(done), total: String(total) });
  return `${head}\n${pendingSteps.join("\n")}`;
}

/**
 * Незакрытые шаги плана (S5): те же критерии `isUnconfirmed`, что у аудита.
 * Единый источник для финального аудита и улики критика — не дублируем.
 */
export function pendingStepsOf(plan: Plan | null): string[] {
  if (!plan) return [];
  return plan.steps.flatMap((s) => (isUnconfirmed(s) ? [`${s.id}. ${s.description}`] : []));
}

/**
 * Шаг считается незакрытым, если он не done/skipped ИЛИ закрыт по `manual:`,
 * но без наблюдения (W2 спеки turn-runtime-gate): «проверил глазами» без
 * записи не подтверждает пункт.
 */
export function isUnconfirmed(s: PlanStep): boolean {
  if (s.status !== "done" && s.status !== "skipped") return true;
  if (s.status !== "done") return false;
  if (!needsBehaviorEvidence(s)) return false;
  const parsed = s.check ? parseCheck(s.check) : null;
  return parsed?.kind === "manual" && !String(s.note || "").trim();
}

/**
 * Read-only фаза аудита: вычисляет вердикт, но не трогает живой план и skip-бюджет.
 * Вызывается спекулятивно, пока критик ещё ждёт ответ провайдера.
 */
export async function computeFinalAudit(d: FinalAuditHost): Promise<PreparedAudit> {
  // Нет активного трекера: аудитим последний завершённый план вместо bail.
  if (!d.tracker) {
    if (!d.completedPlan) {
      // Final typecheck gate without a plan: a turn that left files broken in
      // `tsc` must not end with "success". The map is filled by the execution
      // plugin from write/edit results and cleared by a clean re-write.
      if (d.typecheckFailures.size === 0) {
        return { result: null, effects: noEffects(), skippedReason: "no plan to audit" };
      }
      // Карта typecheckFailures — сигналы lint-on-write; она может устареть.
      // Перед провалом перепроверяем проект реальным tsc (см. helper).
      const files = [...d.typecheckFailures.keys()];
      const live = await recheckStaleTypecheck(d.baseDir, files, d.typecheckRunner);
      if (live.kind === "ok") {
        return { result: null, effects: noEffects(), skippedReason: "project typecheck ok" };
      }
      if (live.kind === "failed") return { result: live.result, effects: noEffects() };
      return {
        result: {
          passed: false,
          done: 0,
          total: 0,
          pendingSteps: files.map((f) => `${f}: typecheck failed`),
          missingFiles: [],
          summary: `project typecheck failed in ${files.length} file(s)`,
        },
        effects: noEffects(),
      };
    }
    const original = d.completedPlan;
    const plan = cloneForAudit(original);
    autoCloseEvidenceSteps(d, plan);
    const audit = await d.auditor.audit(plan, { mutated: d.mutatedThisTurn });
    const pendingSteps = pendingStepsOf(plan);
    const done = plan.steps.filter((s) => s.status === "done").length;
    return {
      result: {
        passed: audit.passed && pendingSteps.length === 0,
        done,
        total: plan.steps.length,
        pendingSteps,
        missingFiles: audit.missingFiles,
        summary: summaryWithPending(done, plan.steps.length, pendingSteps, audit.summary),
        testNote: audit.testNote,
        typecheck: audit.typecheck,
      },
      effects: { target: "completed", updates: collectUpdates(original, plan) },
    };
  }
  if (d.auditSkipsRemaining > 0) {
    // Бюджет списывается только при принятии вердикта (applyFinalAuditEffects).
    return {
      result: null,
      effects: { ...noEffects(), skipRemaining: d.auditSkipsRemaining - 1 },
      skippedReason: "audit skip budget",
    };
  }
  const original = d.tracker.getPlan();
  const plan = cloneForAudit(original);
  autoCloseEvidenceSteps(d, plan);
  const audit = await d.auditor.audit(plan, { mutated: d.mutatedThisTurn });
  const pendingSteps = pendingStepsOf(plan);
  const done = plan.steps.filter((s) => s.status === "done").length;
  return {
    result: {
      passed: audit.passed && pendingSteps.length === 0,
      done,
      total: plan.steps.length,
      pendingSteps,
      missingFiles: audit.missingFiles,
      summary: summaryWithPending(done, plan.steps.length, pendingSteps, audit.summary),
      testNote: audit.testNote,
      typecheck: audit.typecheck,
    },
    effects: { target: "active", updates: collectUpdates(original, plan) },
  };
}

/** Применяет эффекты только по принятому вердикту (после критика). */
export function applyFinalAuditEffects(d: FinalAuditHost, effects: AuditEffects): void {
  if (effects.skipRemaining !== undefined) d.setAuditSkipsRemaining(effects.skipRemaining);
  if (!effects.target || effects.updates.length === 0) return;
  const plan = effects.target === "active" ? d.tracker?.getPlan() : d.completedPlan;
  if (!plan) return;
  for (const update of effects.updates) {
    const step = plan.steps.find((s) => s.id === update.id);
    // Шаг переписан между prepare и commit (re-plan) — свежую запись не затираем.
    if (!step || step.status !== update.from.status || step.note !== update.from.note) continue;
    step.status = update.status;
    step.note = update.note;
  }
  d.store.saveActive(plan);
  d.flushSessionPlan();
}

/**
 * Финальный аудит активного/завершённого плана: файлы, тесты, tsc, пендинги.
 * Null — аудитить нечего (нет трекера и завершённого плана).
 * Обычный (не спекулятивный) путь применяет эффекты сразу, как и раньше.
 */
export async function runFinalAudit(d: FinalAuditHost): Promise<FinalAuditResult | null> {
  const { result, effects } = await computeFinalAudit(d);
  applyFinalAuditEffects(d, effects);
  return result;
}
