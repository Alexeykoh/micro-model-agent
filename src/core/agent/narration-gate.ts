/**
 * Пре-исполнительный гейт narration: молчаливый пакет тулов не исполняется.
 *
 * Постфактум-директива (`applyBatchSignals`) ставится уже после side effects —
 * пользователь видит результат раньше, чем объяснение, и не отличает работу от
 * зависания. Гейт проверяет `textContent` ДО `ToolBatchExecutor.execute`:
 * молчаливый пакет возвращается модели на переиздание с одной короткой строкой.
 *
 * Бюджет `NARRATION_GATE_RETRIES` ограничен: после него пакет исполняется как
 * раньше, иначе модель без narration зависла бы до `maxToolIterations`.
 */
import type { ContextManager } from "../context/manager";
import type { Logger } from "../../logger/app-logger";
import { t } from "../../i18n/index";
import { MIN_NARRATION_CHARS, NARRATION_GATE_RETRIES } from "./constants";
import type { LoopState } from "./loop-state";
import { issueDirective } from "./directives";

/** Входные данные гейта: состояние петли, контекст и текст ответа модели. */
export interface NarrationGateInput {
  state: LoopState;
  contextManager: ContextManager;
  logger: Logger;
  textContent: string;
}

/**
 * Пора ли вернуть молчаливый пакет модели, не исполняя его. Чистая функция:
 * счётчик серии — существующий `consecutiveSilentBatches`, новых полей нет.
 */
export function shouldGateNarration(textContent: string, silentBatches: number): boolean {
  if (textContent.trim().length >= MIN_NARRATION_CHARS) return false;
  return silentBatches < NARRATION_GATE_RETRIES;
}

/**
 * Применяет гейт: инкрементирует серию, ставит директиву и пишет диагностику.
 * Возвращает `true`, если пакет нужно вернуть модели (не исполнять).
 */
export function applyNarrationGate(inp: NarrationGateInput): boolean {
  if (!shouldGateNarration(inp.textContent, inp.state.consecutiveSilentBatches)) return false;

  inp.state.consecutiveSilentBatches += 1;
  // Постфактум-директива на пороге 3 не должна дублировать текст гейта.
  inp.state.narrationNudged = true;

  const text = t("exec.narration_required", {
    count: String(inp.state.consecutiveSilentBatches),
  });
  issueDirective(inp.contextManager, "narration", text);

  inp.logger.diagnostic(
    "warn",
    `Narration gate: silent tool batch not executed (${inp.state.consecutiveSilentBatches}/${NARRATION_GATE_RETRIES})`,
  );
  return true;
}

/**
 * Гейт для фазы LLM: не трогает уже начавшуюся серию одинаковых вызовов —
 * структурная duplicate-защита важнее и должна сработать.
 */
export function gateSilentToolBatch(
  sawToolCall: boolean,
  textContent: string,
  state: LoopState,
  contextManager: ContextManager,
  logger: Logger,
): boolean {
  if (!sawToolCall || state.repeatedToolCount > 0) return false;
  return applyNarrationGate({ state, contextManager, logger, textContent });
}
