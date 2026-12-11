// Per-session статус слотов пула: счётчики, busy-агрегаты, резервы.
// Вынесено из `state.ts` (правило #1: ≤300 строк/файл). Сам `WebUiState`
// (типы, создание, broadcast) остаётся в `state.ts`.
import { broadcast, type RuntimeState, type SseTransport } from "../state";
import { causeOf, logDegraded, type DiagnosticLogger } from "../../../logger/diagnose";

/** Счётчики очереди по сессиям (для бейджей вкладок; legacy-слот мимо). */
export function queuedCounts(s: RuntimeState): Record<string, number> {
  return s.pool.queuedCounts();
}

/** Занята ли сессия: бежит или стоит в очереди. */
export function isSessionBusy(s: RuntimeState, id: string): boolean {
  return s.pool.isBusy(id) || (s.pool.queuedCounts()[id] ?? 0) > 0;
}

/**
 * Per-session статус для SSE `state` и `GET /api/state`: глобальные
 * `busy/queueLen` (совместимость) + `runningSessionIds` и счётчики `queued`
 * по сессиям для бейджей вкладок (`runningSessionId` — первый, legacy).
 */
export function sessionStatus(s: RuntimeState): {
  busy: boolean;
  queueLen: number;
  runningSessionId: string | null;
  runningSessionIds: string[];
  /** Сессии с приостановленным ходом — кнопка «продолжить» (INV-P5). */
  pausedIds: string[];
  queued: Record<string, number>;
  queuedIds: Record<string, string[]>;
} {
  const running = s.pool.busyIds();
  const pausedIds: string[] = [];
  for (const id of running) {
    // Пауза живёт на агенте раннера; кэша нет — бегущих слотов мало.
    // `?.()` — честный вызов: тестовые/легаси стабы агента могут не иметь
    // метода, проекция состояния не обязана падать из-за этого.
    if (s.pool.getRunner(id)?.agent.isPaused?.()) pausedIds.push(id);
  }
  return {
    busy: s.busy,
    queueLen: s.pool.totalQueued(),
    runningSessionId: running[0] ?? null,
    runningSessionIds: running,
    pausedIds,
    queued: s.pool.queuedCounts(),
    queuedIds: s.pool.queuedIdsBySession(),
  };
}

/** Пересчёт агрегатов после переходов слотов (любой бежит → busy). */
export function syncBusy(s: RuntimeState): void {
  s.busy = s.pool.anyBusy();
  s.agentRunning = s.busy;
}

/**
 * Рассылает полный снапшот сессии SSE-событием `state` — единственная форма
 * апдейта сайдбара. `sessionId` штампуется, чтобы клиент положил снапшот во
 * вкладку-владельца (без него — активная/глобальная проекция).
 *
 * Без явного id ставим серверно-активную сессию: иначе снапшот одной сессии
 * переписывал состояние чужой вкладки на клиенте (аудит §6.12, гонка смены
 * активной сессии).
 */
export function pushState(
  s: RuntimeState & SseTransport & { activeSessionId?: string; logger?: DiagnosticLogger },
  sessionId?: string | null,
): void {
  const owner = sessionId ?? s.activeSessionId ?? null;
  const base = {
    type: "state",
    ts: Date.now(),
    ...sessionStatus(s),
    ...(owner ? { sessionId: owner } : {}),
  };
  // `getState` асинхронный с W1; тестовые стабы возвращают снимок синхронно —
  // в этом случае порядок событий не меняем.
  const maybe = s.bridge?.getState?.(owner ?? undefined) as unknown;
  if (maybe instanceof Promise) {
    void maybe
      .then((state) => broadcast({ ...base, state: state ?? null }, s))
      .catch((err: unknown) => {
        // INV-15: отказ снапшота не должен выглядеть как «состояние не менялось».
        logDegraded(s.logger, {
          source: "module:webui",
          operation: "webui.state.push",
          kind: "degraded",
          cause: causeOf(err),
        });
      });
    return;
  }
  broadcast({ ...base, state: maybe ?? null }, s);
}

/**
 * Атомарно резервирует слот сессии (по умолчанию legacy без сессии),
 * возвращает токен владения.
 *
 * Звать СИНХРОННО в том же тике, что пречек busy: любой `await` между чеком
 * и резервом даст двум конкурентным сабмитам оба выиграть. Токен явно фиксирует
 * владельца сброса — поздний колбэк провала прошлого хода чужой резерв не снесёт.
 */
export function reserveBusy(s: RuntimeState, id: string | null = null): object {
  const token = s.pool.reserve(id);
  syncBusy(s);
  return token;
}

/**
 * Отпускает слот, только если `token` всё ещё владеет им. Возвращает, был ли
 * вызывающий владельцем (чтобы скипнуть дублирующий бродкаст `state`, когда
 * форвардерный `turn_end` флаг уже сбросил).
 */
export function releaseBusy(s: RuntimeState, token: object, id: string | null = null): boolean {
  const owned = s.pool.release(id, token);
  if (owned) syncBusy(s);
  return owned;
}
