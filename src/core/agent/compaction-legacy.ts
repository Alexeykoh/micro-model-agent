/**
 * Legacy-компакция (2.18.2): интервал, качество, переполнение. Вынесено из
 * `compaction.ts` (правило 6); деградация каждого триггера оставляет запись
 * `compaction` с `reason: "skipped_no_reduction"`, иначе «не требовалась» и
 * «не смогла ужать» неразличимы (INV-15).
 */
import type { Logger } from "../../logger/app-logger";
import type { SessionLogger } from "../session-logger";
import type { HallucinationDetector } from "../../core/hallucination/detector";
import { FORCED_COMPACTION_COOLDOWN, QUALITY_TRIGGER_THRESHOLD } from "./constants";

/** Срез `ContextManager`, нужный legacy-триггерам. */
export interface LegacyContext {
  needsCompaction(): boolean;
  compact(opts?: { llmSummary?: string }): unknown | null;
  getQuality(): number;
  getCompactionCount(): number;
  getEstimatedTokens(): number;
  getBudget(): { history: number };
  getKnownFiles(): string[];
}

/** Срез состояния петли для quality-триггера. */
export interface LegacyState {
  iteration: number;
  lastForcedCompactionIteration: number;
}

export interface LegacyCompactionDeps {
  contextManager: LegacyContext;
  logger: Pick<Logger, "debug" | "diagnostic">;
  slog: Pick<SessionLogger, "logCompaction">;
  hallucinationDetector: Pick<HallucinationDetector, "addKnownFiles">;
  /** LLM-сводка удалённых turns (fail-open: отсутствие → null). */
  summarize: () => Promise<string | null>;
}

/** Отказ ужать: явная запись вместо молчаливого `return` (INV-15). */
export function logSkippedNoReduction(
  deps: Pick<LegacyCompactionDeps, "slog">,
  iteration: number,
): void {
  deps.slog.logCompaction({
    reason: "skipped_no_reduction",
    iteration,
    strategy: "legacy",
  });
}

export async function compactLegacyInterval(
  deps: LegacyCompactionDeps,
  iteration: number,
): Promise<void> {
  const { contextManager } = deps;
  if (!contextManager.needsCompaction()) return;
  const llmSummary = await deps.summarize();
  const result = contextManager.compact(llmSummary ? { llmSummary } : undefined);
  if (!result) {
    logSkippedNoReduction(deps, iteration);
    return;
  }
  deps.logger.debug("Context compacted");
  deps.slog.logCompaction({ reason: "interval", iteration, ...result });
  deps.hallucinationDetector.addKnownFiles(contextManager.getKnownFiles());
}

export async function compactLegacyQuality(
  deps: LegacyCompactionDeps,
  state: LegacyState,
): Promise<void> {
  const { contextManager } = deps;
  const iteration = state.iteration;
  const quality = contextManager.getQuality();
  const cooldownElapsed =
    iteration - state.lastForcedCompactionIteration >= FORCED_COMPACTION_COOLDOWN;
  if (quality >= QUALITY_TRIGGER_THRESHOLD || contextManager.getCompactionCount() <= 0) return;
  if (!cooldownElapsed) return;
  state.lastForcedCompactionIteration = iteration;
  const llmSummary = await deps.summarize();
  const result = contextManager.compact(llmSummary ? { llmSummary } : undefined);
  if (!result) {
    logSkippedNoReduction(deps, iteration);
    return;
  }
  deps.logger.diagnostic("warn", `Low context quality (${quality}%) — forced compaction`);
  deps.slog.logCompaction({
    reason: `quality-triggered (${quality}% < ${QUALITY_TRIGGER_THRESHOLD}%)`,
    iteration,
    ...result,
  });
  deps.hallucinationDetector.addKnownFiles(contextManager.getKnownFiles());
}

export async function compactLegacyOverflow(
  deps: LegacyCompactionDeps,
  iteration: number,
): Promise<void> {
  const { contextManager } = deps;
  const currentTokens = contextManager.getEstimatedTokens();
  const budget = contextManager.getBudget();
  if (currentTokens <= budget.history) return;
  const llmSummary = await deps.summarize();
  const result = contextManager.compact(llmSummary ? { llmSummary } : undefined);
  if (!result) {
    logSkippedNoReduction(deps, iteration);
    return;
  }
  deps.logger.diagnostic(
    "warn",
    `Context overflow (${currentTokens} > ${budget.history}), forced compaction`,
  );
  deps.slog.logCompaction({
    reason: `overflow (${currentTokens} > ${budget.history})`,
    iteration,
    ...result,
  });
  deps.hallucinationDetector.addKnownFiles(contextManager.getKnownFiles());
}
