// Вебовый хук `reconfigure` — вынесен из `module.ts` (правило #1).
import type { AppConfig } from "../../../config/types";
import { errMsg } from "../../../utils/error";
import { broadcast, type RuntimeState, type SessionStore, type SseTransport } from "../state";
import { pushState } from "../session/session-status";

/** Куда сообщить, что раннер не применил конфиг (поле `logger` есть у `SessionStore`). */
interface ReconfigureLogger {
  logSilent(level: "debug" | "info" | "warn" | "error", msg: string, meta?: Record<string, unknown>): void;
}

/**
 * Поверхность агента для веб-хука reconfigure. Узкая, чтобы тесты стабили
 * без конструирования настоящего `Agent` (а то потянет всю петлю).
 */
export interface WebReconfigurableAgent {
  reconfigure(config: AppConfig, opts?: { probe?: boolean }): void | Promise<void>;
  readonly contextManager: { getBudget(): { history: number } };
}

/**
 * Догоняет конфиг все закешированные раннеры (best-effort). Экспортируется,
 * чтобы очистка неактуальной модели (INV-P1) применялась и к живым сессиям, а
 * не только к основному агенту.
 */
export async function reconfigureRunners(
  state: Pick<RuntimeState, "pool"> & { logger?: ReconfigureLogger },
  config: AppConfig,
): Promise<void> {
  for (const id of state.pool.runnerIds()) {
    try {
      await state.pool.getRunner(id)?.agent.reconfigure(config, { probe: false });
    } catch (err) {
      // Результат reconfigure сохраняем, даже если раннер упал, но молчать
      // нельзя: живая сессия осталась на старом конфиге (INV-15).
      const cause = errMsg(err);
      state.logger?.logSilent("warn", `webui.reconfigure_runner: runner ${id} did not apply config — ${cause}`, {
        source: "module:webui",
        operation: "webui.reconfigure_runner",
        kind: "failed",
        cause,
        detail: { runner: id },
      });
    }
  }
}

/**
 * Строит вебовый хук `reconfigure`. Он может менять окно/бюджет контекста,
 * и кешнутый лимит сайдбара (история прошлого хода, `budget.history`) протухает.
 * Перечитываем живой бюджет и пушим событие `state`, чтобы браузер обновился
 * сразу, не дожидаясь следующего хода или 2с-полла `/api/state`.
 */
export function makeReconfigure(
  state: RuntimeState & SessionStore & SseTransport,
  agent: WebReconfigurableAgent,
  after?: () => Promise<void> | void,
  enforceModel?: () => Promise<boolean>,
): (config: AppConfig) => Promise<void> {
  return async (config) => {
    const windowBefore = config.contextWindow;
    await agent.reconfigure(config);
    const probeChanged = config.contextWindow !== windowBefore;
    // Конфиг shared-объект, но бюджеты/провайдер живут в агентах: догоняем
    // всех закешированных раннеров (best-effort, по одному — редкая операция).
    // Проба — один раз на операцию (INV-W6): раннеры применяют конфиг с
    // `{ probe: false }`, сетевую context-probe делает только основной агент.
    await reconfigureRunners(state, config);
    const limit = agent.contextManager.getBudget().history;
    state.usage = { ...state.usage, contextLimit: limit };
    // Тот же лимит — во все per-session снимки, иначе чужой таб покажет
    // протухший знаменатель после смены модели/окна.
    for (const id of Object.keys(state.sessionUsage)) {
      state.sessionUsage[id] = { ...state.sessionUsage[id], contextLimit: limit };
    }
    // Провайдер мог смениться: рефреш списка моделей уходит в ФОН (INV-W5 —
    // сеть не входит в путь ответа `POST /api/config`), а его результат клиент
    // получает событиями `models` (и `config`, если проба подправила окно).
    pushState(state);
    if (after) void refreshModelsInBackground(state, after, probeChanged, enforceModel);
  };
}

/**
 * Фоновый рефреш списка моделей: результат сообщается SSE-событиями, а не
 * HTTP-ответом. Провал рефреша не отменяет уже применённый reconfigure.
 */
async function refreshModelsInBackground(
  state: SseTransport,
  after: () => Promise<void> | void,
  probeChanged: boolean,
  enforceModel?: () => Promise<boolean>,
): Promise<void> {
  try {
    await after();
  } catch {
    /* результат reconfigure сохраняем, даже если рефреш моделей упал */
  }
  // INV-P1: список получен — если активной модели в нём нет, сбрасываем её
  // и сообщаем клиентам об изменении конфига, а не только списка.
  let modelCleared = false;
  if (enforceModel) {
    try {
      modelCleared = await enforceModel();
    } catch {
      /* сбой проверки не отменяет уже применённый reconfigure */
    }
  }
  broadcast({ type: "models", ts: Date.now() }, state);
  if (probeChanged || modelCleared) broadcast({ type: "config", ts: Date.now() }, state);
}
