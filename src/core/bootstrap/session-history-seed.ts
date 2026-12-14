/**
 * Подхват истории сессии при resume. Вынесено из `session-runner-wiring.ts`
 * (правило 6): здесь только чтение истории и `agent.setContext`, без сборки
 * Agent-deps.
 *
 * `seedRunnerHistory` — web-runner (sessionId известен); `seedAgentHistory` —
 * главный Agent после reload (активная сессия из SessionManager).
 */
import type { Agent } from "../agent";
import type { SessionManager } from "../../modules/session/index";
import type { Logger } from "../../logger/app-logger";

/** Подхват истории конкретной сессии (web-runner), с фолбэком на active id. */
export function seedRunnerHistory(
  agent: Agent,
  sessionManager: SessionManager,
  sessionId: string,
  logger?: Logger,
): number {
  try {
    const activeId = sessionManager.getActiveMeta?.()?.id;
    const ids = [sessionId, activeId].filter((id): id is string => typeof id === "string");
    for (const id of ids) {
      const history = sessionManager.getHistory(id);
      if (history.length > 0) {
        agent.setContext(history);
        logger?.diagnostic?.("info", `resume: seeded ${history.length} messages for ${id}`);
        return history.length;
      }
    }
    logger?.diagnostic?.("info", `resume: no history for ${sessionId}`);
    return 0;
  } catch (err) {
    logger?.warn(`history seed failed for ${sessionId}: ${String((err as Error)?.message ?? err)}`);
    return 0;
  }
}

/**
 * Подхват истории активной сессии в главный Agent (bootstrap-путь, не web-runner).
 * Без него reload создаёт новый контекст: модель видит только новый запрос и
 * заново исследует задачу (ses_mxmul015: msgs=2 после перезагрузки).
 */
export function seedAgentHistory(
  agent: Agent,
  sessionManager: SessionManager,
  logger?: Logger,
): number {
  try {
    const activeId = sessionManager.getActiveMeta?.()?.id;
    if (!activeId) return 0;
    const history = sessionManager.getHistory(activeId);
    if (history.length === 0) {
      logger?.diagnostic?.("info", `resume: active ${activeId} has no history`);
      return 0;
    }
    agent.setContext(history);
    logger?.diagnostic?.("info", `resume: seeded ${history.length} messages for ${activeId}`);
    return history.length;
  } catch (err) {
    logger?.warn(`history seed failed: ${String((err as Error)?.message ?? err)}`);
    return 0;
  }
}
