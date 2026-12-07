/** Серия веб-разведки без результата: одноразовая директива «сведи к результату». */
import { t } from "../../i18n/index";
import type { ContextManager } from "../../core/context/manager";
import type { Logger } from "../../logger/app-logger";
import type { ToolCall } from "../types";
import type { LoopState } from "./loop-state";
import { MAX_RESEARCH_BATCHES } from "./constants";
import { clearDirective, issueDirective } from "./directives";

/** Внешние веб-тулы: длинная серия без не-web действий — «веб-разведка». */
const RESEARCH_TOOLS = new Set([
  "web_search",
  "web_fetch",
  "web_browse",
  "browser",
  "download_file",
]);

/**
 * Обновляет серию веб-батчей и выдаёт директиву один раз на серию.
 * Серию питает только веб-батч БЕЗ результата: успешный `web_fetch`/`web_search`
 * уже доставил контент, и обещание директивы «без результата» было бы ложью
 * (ses_mxc96pcl_efugkxctgnpaeymb, итерация 11).
 */
export function applyResearchStreak(
  state: LoopState,
  contextManager: ContextManager,
  logger: Logger,
  toolCalls: ToolCall[],
  batchHasSuccess: boolean,
): void {
  const isResearchBatch = toolCalls.length > 0 && toolCalls.every((c) => RESEARCH_TOOLS.has(c.name));
  if (isResearchBatch) {
    if (!batchHasSuccess) state.consecutiveResearchBatches++;
    // Любой веб-батч разрывает ряд подряд идущих не-web батчей с результатом.
    // Успешный веб-батч не питает серию и не сбрасывает её — иначе при
    // чередовании счётчик никогда не наберёт порог.
    state.nonResearchBatchesWithResult = 0;
  } else if (batchHasSuccess) {
    // Посторонний успешный не-web батч НЕ обнуляет серию сразу: иначе
    // `web_search → read_file → web_fetch → read_file` не набирает порог и
    // директива выдаётся заново бесконечно (§1.4 аудита). Снимаем серию
    // только после двух подряд не-web батчей с результатом — это признак,
    // что модель действительно ушла от поиска.
    state.nonResearchBatchesWithResult++;
    if (state.nonResearchBatchesWithResult >= 2) {
      state.consecutiveResearchBatches = 0;
      state.researchNudged = false;
      clearDirective(contextManager, "research");
    }
  }
  if (state.consecutiveResearchBatches >= MAX_RESEARCH_BATCHES && !state.researchNudged) {
    state.researchNudged = true;
    logger.diagnostic(
      "warn",
      `Web-research streak: ${state.consecutiveResearchBatches} batches without a result — directive`,
    );
    issueDirective(
      contextManager,
      "research",
      t("exec.research_convergence", { count: state.consecutiveResearchBatches }),
    );
  }
}
