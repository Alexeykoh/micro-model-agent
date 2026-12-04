/**
 * Нудж-механики тела цикла (`TurnCoordinator`, INV-23): учёт «перфекционизм-цикла»
 * по цели мутации и тест/спек-churn. Вынесено из `core/agent.ts`.
 */
import type { ToolCall } from "../../tools/types";
import type { LoopState } from "./loop-state";
import type { Logger } from "../../logger/app-logger";
import type { ContextManager } from "../context/manager";
import { recordArtifactWrite, testChurnFile } from "./artifact-progress";
import { isWorkMutation } from "../../modules/critic/evidence";
import { MUTATION_CYCLE_NUDGE_THRESHOLD, SEMANTIC_LOOP_STOP_THRESHOLD } from "./constants";
import { t } from "../../i18n/index";
import { issueDirective } from "./directives";

/**
 * Тулы, успешный вызов которых меняет ФС. После них семантическая петля
 * сбрасывается: `edit → test → edit → test` — легитимный цикл, а не застревание.
 */
const FILE_MUTATION_TOOLS = new Set([
  "write_file",
  "append_file",
  "edit_file",
  "delete_file",
  "move_file",
  "create_dir",
]);

export function isFileMutationTool(name: string): boolean {
  return FILE_MUTATION_TOOLS.has(name);
}

/** Прогресс по файлам: снимает счётчики семантической петли и nudge-ключи. */
export function resetSemanticLoop(state: LoopState): void {
  state.toolTargetCounts.clear();
  state.cycleNudgedKeys.clear();
  state.semanticLoopStopped = false;
}

/**
 * Ключ целевого объекта мутации для детекции «перфекционизм-цикла».
 * edit_file/write_file → путь файла; bash → нормализованная команда.
 * Остальные тулы (read-only, bookkeeping) не считаются мутациями.
 * Внимание: в цикле toolCall.arguments — сырая JSON-строка от провайдера.
 */
export function mutationTargetKey(name: string, rawArgs: unknown): string | null {
  let a: Record<string, unknown> | null = null;
  if (typeof rawArgs === "string") {
    try {
      a = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return null;
    }
  } else if (rawArgs && typeof rawArgs === "object") {
    a = rawArgs as Record<string, unknown>;
  }
  if (!a) return null;
  if ((name === "edit_file" || name === "write_file") && typeof a.path === "string") {
    return `write:${a.path.replace(/\\/g, "/").toLowerCase()}`;
  }
  if (name === "bash" && typeof a.command === "string") {
    // Нормализация версий: `npx shadcn@4.22.0 add` / `@4.21.0` / `@latest` —
    // одна цель для перфекционизм-цикла, иначе thrashing по версиям не
    // набирает порог (сессия veloman: 10 shadcn-вызовов с разными версиями).
    const cmd = a.command
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase()
      .replace(/@[\w.-]+(?=\s|$)/g, "@VER")
      .replace(/npx\s+--yes\s+/g, "npx ")
      .slice(0, 80);
    return cmd ? `bash:${cmd}` : null;
  }
  // Bookkeeping-churn: повторы plan/todo над тем же действием с чуть разными
  // аргументами сожгли 10+ итераций (модель «чинила» план вместо работы).
  if ((name === "plan" || name === "todo") && typeof a.action === "string") {
    return `book:${name}:${a.action.toLowerCase()}`;
  }
  // У plan_step нет action — ключ по status, чтобы повторные апдейты
  // били в тот же гард подряд-дубликатов.
  if (name === "plan_step" && typeof a.status === "string") {
    return `book:${name}:${a.status.toLowerCase()}`;
  }
  return null;
}

/**
 * Учитывает цели мутаций батча: прогресс артефактов, счётчики повторов и
 * `mutationsSinceCritic`. Возвращает цели, достигшие порога «перфекционизма».
 * Также считает подряд одиночные `question`-вызовы для батчинг-nudge (INV-H6).
 */
export function accumulateToolTargets(state: LoopState, toolCalls: ToolCall[]): string[] {
  const cycleNudges: string[] = [];
  if (toolCalls.length === 1 && toolCalls[0].name === "question") {
    state.consecutiveSingleQuestions++;
  } else if (toolCalls.some((tc) => tc.name === "question")) {
    state.consecutiveSingleQuestions = 0;
  } else if (toolCalls.length > 0) {
    state.consecutiveSingleQuestions = 0;
  }
  for (const tc of toolCalls) {
    // Прогресс тест/спек-артефактов (обобщённо, по пути файла).
    if (
      (tc.name === "write_file" || tc.name === "edit_file") &&
      typeof tc.arguments.path === "string"
    ) {
      recordArtifactWrite(state.artifactChurn, tc.arguments.path);
    }
    const target = mutationTargetKey(tc.name, tc.arguments);
    if (!target) continue;
    const count = (state.toolTargetCounts.get(target) ?? 0) + 1;
    state.toolTargetCounts.set(target, count);
    // Жёсткая семантическая петля: одна и та же bash-цель атакуется снова и
    // снова под разными обёртками. Nudge на 5 уже был (ниже), но слабая
    // модель его игнорирует — на 8 завершаем ход, а не ждём maxToolIterations.
    if (count >= SEMANTIC_LOOP_STOP_THRESHOLD && target.startsWith("bash:")) {
      state.semanticLoopStopped = true;
    }
    if (count >= MUTATION_CYCLE_NUDGE_THRESHOLD && !state.cycleNudgedKeys.has(target)) {
      state.cycleNudgedKeys.add(target);
      cycleNudges.push(target);
    }
  }
  for (const tc of toolCalls) {
    if (isWorkMutation(tc.name)) state.mutationsSinceCritic++;
  }
  return cycleNudges;
}

/**
 * Нуджи после батча тулов (не ломая парность assistant(tool_calls) → tool(results)):
 * «перфекционизм-цикл» и тест/спек-churn.
 */
export function applyBatchNudges(
  state: LoopState,
  cycleNudges: string[],
  ctx: { logger: Logger; contextManager: ContextManager },
): void {
  const { logger, contextManager } = ctx;
  if (cycleNudges.length > 0) {
    logger.diagnostic(
      "info",
      `Perfectionism cycle detected (${cycleNudges.length} target(s) at ${MUTATION_CYCLE_NUDGE_THRESHOLD}+ mutations) — nudging model to finalize`,
    );
    issueDirective(
      contextManager,
      "cycle",
      `You have already modified or re-run the same target many times (e.g. ${cycleNudges[0]}). If the latest output is correct, STOP polishing and answer with a final text response. More identical edits will not change the result.`,
    );
  }

  // Question-batching (INV-H6): два одиночных вопроса подряд — нudge собрать
  // следующее в один вызов `question` с несколькими questions.
  if (state.consecutiveSingleQuestions >= 2 && !state.questionBatchNudged) {
    state.questionBatchNudged = true;
    logger.diagnostic(
      "info",
      `Consecutive single-question calls (${state.consecutiveSingleQuestions}) — nudging to batch questions`,
    );
    issueDirective(
      contextManager,
      "question_batch",
      "You have asked questions one by one. Batch the remaining questions into a SINGLE `question` call with multiple `questions` — separate single-question calls cost a full turn each.",
    );
  }

  // Тест/спек-churn: серия правок тестов без единой production-правки.
  const churnFile = testChurnFile(state.artifactChurn);
  if (churnFile) {
    state.artifactChurn.nudged = true;
    logger.diagnostic(
      "info",
      `Test/spec artifact churn: "${churnFile}" repeatedly edited with no production changes — nudging to implement or change approach`,
    );
    issueDirective(contextManager, "artifact_churn", t("exec.test_churn_nudge", { file: churnFile }));
  }
}
