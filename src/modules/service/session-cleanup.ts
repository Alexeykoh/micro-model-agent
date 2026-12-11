/**
 * Единая очистка удаляемой сессии в сервисе.
 *
 * Раньше `/v1/sessions/:id`, `/v1/host/sessions/:id` и `/delete` чистили разные
 * подмножества per-session структур (где-то только план, где-то ещё и
 * субагенты), поэтому удаление сессии оставляло хвосты. Здесь один список:
 * слот пула (раннер и его usage-трекер), envelopes, субагенты, skills-форк,
 * задачи сессии (их usage), detached-таймеры и висящие вопросы.
 */
import type { AgentServiceState } from "./state";

/** Убрать все in-memory следы сессии; идемпотентно, best-effort. */
export function cleanupSession(s: AgentServiceState, sessionId: string): void {
  s.pool.drop(sessionId);
  s.envelopes.clear(sessionId);
  s.subagentRuns.forgetSession(sessionId);
  s.tasks.forgetSession(sessionId);
  clearDetached(s, sessionId);
  clearQuestions(s, sessionId);
  try {
    s.deps.skills?.dropSession?.(sessionId);
  } catch {
    /* best-effort: скиллы не должны мешать удалению */
  }
  try {
    s.deps.execModule?.forgetSession?.(sessionId);
  } catch {
    /* best-effort: план не должен мешать удалению */
  }
}

/** Снять окно reconnect отвязанного хода сессии. */
function clearDetached(s: AgentServiceState, sessionId: string): void {
  const timer = s.detachedTimers.get(sessionId);
  if (!timer) return;
  clearTimeout(timer);
  s.detachedTimers.delete(sessionId);
}

/** Снять висящие вопросы сессии: их владелец удалён, ответить будет некому. */
function clearQuestions(s: AgentServiceState, sessionId: string): void {
  for (const [id, pending] of s.pendingQuestions) {
    if (pending.sessionId !== sessionId) continue;
    if (pending.timer !== undefined) clearTimeout(pending.timer);
    s.pendingQuestions.delete(id);
  }
}
