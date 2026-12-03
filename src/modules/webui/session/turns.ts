// Оркестрация ходов `mma web`: сабмиты, per-session слоты, очереди, дренаж.
// Вынесено из `util.ts` (правило #1: ≤300 строк/файл). В `util.ts` остаются
// чистый транспорт (auth, тела, JSON, ошибки) и `tryOpenBrowser`.
//
// Web ВСЕГДА идёт через per-session раннер (`SessionRunner`): legacy-путь
// однo-сессионного main-агента удалён. Главный агент обслуживает только CLI/REPL
// (и хост-команды/плагины), не ходы браузера.
import type {
  SessionStore,
  RuntimeState,
  ConfigStore,
  HttpTransport,
  SseTransport,
  WorkspaceStore,
  SseEvent,
} from "../state";
import { broadcast } from "../state";
import { pushState, releaseBusy, reserveBusy, syncBusy } from "./session-status";
import { pushQueue } from "./queue-events";
import { pushSteer } from "./steer-events";
import { steerInbox } from "../../../runtime/run-pool/pool-steer";
import type { QueueDisplay } from "../../../runtime/run-pool/queued-message";
import { makeForwarder } from "./forward";
import { makeRunAgent } from "./run-agent";
import { validatePost } from "./session-post";
import type { HostBridgeSubmitOptions } from "../../types";
import type { SessionRunner } from "../../../core/bootstrap/session-runner";
import { beginEgressTurn, endEgressTurn } from "../../security/data-policy/turn-journal";
import { attachEgressTurn } from "./egress-turn";
import { scrubError } from "../util";
import type { ClientTz } from "../../../core/prompt-facts";
import { applyInitContext } from "../../onboarding/init-run";

/** Внутренний флаг веб-команды `/init`: ход с ограничениями онбординга. */
export type WebTurnOptions = HostBridgeSubmitOptions & { init?: boolean; clientId?: string };

/**
 * Стартует ход в уже зарезервированном слоте сессии: спавн/подъём её раннера.
 * `target` всегда конкретная сессия (слот может быть `null` только в тестах
 * через `finishTurn` — ключ слота при этом `""`).
 */
function startTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  target: string | null,
  text: string,
  images: string[],
  token: object,
  init: boolean,
): void {
  const sessionId = target ?? "";
  let runner: SessionRunner;
  try {
    runner = s.pool.getOrCreateRunner(sessionId);
  } catch (err) {
    releaseBusy(s, token, target);
    pushState(s, target);
    throw err;
  }
  try {
    runRunnerTurn(s, runner, text, images, sessionId, token, init);
  } catch (err) {
    releaseBusy(s, token, target);
    pushState(s, target);
    throw err;
  }
}

/**
 * Ход фабричного раннера: картинки — в его контекст, события — с явным
 * sessionId (не через activeSessionId-штамп — при параллели у него чужой),
 * форвардер и runAgent — свежие на ход (изоляция буферов и id тул-событий).
 */
function runRunnerTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  runner: SessionRunner,
  text: string,
  images: string[],
  sessionId: string,
  token: object,
  init: boolean,
): void {
  if (init && (!runner.toolCtx || !s.workspace)) {
    throw new Error("init_scope_unavailable");
  }
  for (const url of images) {
    runner.contextManager.addPendingImage({ type: "image_url", image_url: { url } });
  }
  // B18b: часовой пояс клиента — в агента до хода (пересборка статики только
  // при смене). Структурный тип вместо импорта core/agent (гейт INV-3);
  // стаб-раннеры тестов без метода молча пропускают.
  const setTz = (runner.agent as { setClientTz?: (tz: ClientTz | undefined) => void }).setClientTz;
  if (typeof setTz === "function") {
    setTz.call(runner.agent, s.pool.getClientTz(sessionId));
  }
  const setSteer = (
    runner.agent as {
      setSteerPort?: (
        port: import("../../../core/api/steer").SteerPort,
        id: string,
        events?: (e: import("../../../core/api/steer").SteerEvent) => void,
      ) => void;
    }
  ).setSteerPort;
  if (typeof setSteer === "function") {
    setSteer.call(runner.agent, steerInbox(s.pool), sessionId, (e) => pushSteer(s, e));
  }
  s.activeSessionId = sessionId;
  const dlpEnabled = s.config?.security?.dataPolicy?.enabled ?? true;
  if (dlpEnabled) beginEgressTurn(sessionId);
  const sink = (ev: SseEvent): void => {
    const withEgress = attachEgressTurn(runner.sessionManager, sessionId, ev);
    broadcast({ sessionId, ...withEgress }, s);
  };
  const ownerRef = { current: sessionId as string | null };
  const forwarder = makeForwarder(s, sink, {
    onQueueDrained: (owner) => finishTurn(s, owner),
    ownerRef,
  });
  const runAgent = makeRunAgent({
    agent: runner.agent,
    state: s,
    forwarder,
    ownerSessionId: sessionId,
    ownerRef,
    execModule: runner.execModule,
    contextWindow: s.config?.contextWindow,
    contextManager: runner.contextManager,
  });
  pushState(s, sessionId);
  // Наблюдатель прогонов субагентов: sink живёт на контексте раннера, форки
  // его наследуют, поэтому вложенные субагенты тоже попадают в ту же вкладку.
  if (runner.toolCtx && s.subagentRuns) {
    runner.toolCtx.subagentRuns = s.subagentRuns.sink((ev) => broadcast(ev, s));
  }
  // INV-I2: ограничения /init живут ровно один ход и снимаются в finally,
  // даже если ход прерван или агент упал.
  const restoreInit =
    init && runner.toolCtx && s.workspace
      ? applyInitContext(runner.agent, runner.toolCtx, s.workspace)
      : null;
  const turn = runAgent.run(text);
  if (restoreInit)
    void turn.finally(restoreInit).catch((err) => {
      s.logger?.logSilent("debug", `[webui] init scope restore failed: ${String(err)}`);
    });
  turn.catch((err: unknown) => {
    // Ход не дошёл до turn_end — агрегат DLP отбрасываем, чтобы он не попал
    // в следующий ход этой сессии.
    if (dlpEnabled) endEgressTurn(sessionId);
    // Тот же контракт владения, что у legacy: turn_end уже сбросил слот —
    // второй error не шлём, репортим только незапустившийся сабмит.
    if (releaseBusy(s, token, sessionId)) {
      broadcast({ type: "error", ts: Date.now(), sessionId, error: scrubError(err) }, s);
      pushState(s, sessionId);
    }
  });
}

/**
 * Завершает ход слота и стартует следующий queued (per-session FIFO).
 * Вызывается из форвардерного `onTurnEnd` (слот уже сброшен форвардером,
 * вызов синхронен, вклиниться некому). Возвращает, стартовал ли ход.
 */
export function finishTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  id: string | null,
): boolean {
  s.pool.forceRelease(id);
  syncBusy(s);
  pushState(s, id);
  // Ход разбудил модель — повторяем холодную пробу /props (INV-R2/R7).
  if (s.providerReasoning?.().needsReprobe === true) void s.refreshProviderCapabilities?.();
  const next = s.pool.shift(id);
  if (!next) return false;
  if (next.sessionId && s.sessionManager && !s.sessionManager.get(next.sessionId)) {
    // Сессия исчезла между постановкой и дренажем — дропаем запись.
    return false;
  }
  // Голова ушла из очереди и сейчас станет ходом: клиент переносит её блок из
  // pending-зоны в транскрипт. Событие идёт ДО первого текста нового хода.
  pushQueue(s, id, "start", next.id);
  const token = reserveBusy(s, id);
  pushState(s, id);
  try {
    startTurn(s, id, next.text, next.images, token, false);
  } catch {
    // Спавн упал после резерва (сессия испарилась): слот уже отпущен
    // в startTurn, запись дропнута — сообщаем владельцу в ленту.
    broadcast({ type: "error", ts: Date.now(), sessionId: id, error: "spawn_failed" }, s);
    return false;
  }
  return true;
}

/**
 * `POST /api/message`: ход — сразу в свободный слот сессии, иначе в её очередь.
 *
 * Параллелизм per-session: слоты разных сессий не блокируют друг друга —
 * занятость проверяется только по слоту-владельцу. Атомарность решения
 * (проверка + резерв/постановка — синхронно, без await между) не даёт двум
 * конкурентным POST в одну сессию оба выиграть слот.
 *
 * Ход идёт — сообщение не отклоняется `409 busy`, а встаёт в очередь входящих
 * (`202 {queued: n}`) и выполняется следующим ходом по завершении текущего.
 * Хвост сверх `MAX_QUEUE_LENGTH` — `429 queue_full`.
 */
/**
 * Итог диспатча хода. Транспорт сам решает, как его показать: HTTP — JSON,
 * `Host.submit` — значение для плагинов/адаптеров (split W10).
 */
export type SubmitOutcome =
  | {
      ok: true;
      sessionId: string;
      queued?: number;
      queuedForSession?: number;
      id?: string;
      display?: QueueDisplay;
      steered?: true;
    }
  | { ok: false; status: number; error: string };

/**
 * Диспатчит валидное сообщение: в очередь занятого слота или сразу в ход.
 * Проверка занятости и резерв/постановка — синхронно, без await между:
 * иначе два конкурентных POST в одну сессию оба выиграют слот.
 */
function dispatchTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  parsed: {
    text: string;
    images: string[];
    target: string;
    display: "strip" | "steer";
    clientId?: string;
    clientTz?: ClientTz;
  },
  init: boolean,
  allowSteer = false,
): SubmitOutcome {
  const { text, images, target, display, clientId, clientTz } = parsed;
  if (clientTz) s.pool.setClientTz(target, clientTz);
  if (s.pool.isBusy(target) && init) return { ok: false, status: 409, error: "busy" };
  if (s.pool.isBusy(target)) {
    if (allowSteer && display === "steer") {
      const id = `st${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      const result = steerInbox(s.pool).push({
        id,
        clientId: clientId || id,
        sessionId: target,
        text,
        images,
        ts: Date.now(),
      });
      if (result === "full") return { ok: false, status: 429, error: "steer_full" };
      pushState(s, target);
      pushSteer(s, { action: "add", sessionId: target, id, clientId: clientId || id, text, images: images.length });
      return { ok: true, sessionId: target, steered: true, id };
    }
    const queued = s.pool.enqueue(target, text, images, target, "strip");
    if (queued === null) return { ok: false, status: 429, error: "queue_full" };
    pushState(s, target);
    pushQueue(s, target, "add", queued.id);
    return {
      ok: true,
      sessionId: target,
      queued: s.pool.totalQueued(),
      queuedForSession: s.pool.queueLen(target),
      id: queued.id,
      display: queued.display,
    };
  }
  const token = reserveBusy(s, target);
  pushState(s, target);
  try {
    startTurn(s, target, text, images, token, init);
  } catch {
    return { ok: false, status: 500, error: "spawn_failed" };
  }
  return { ok: true, sessionId: target };
}

/**
 * Единая точка входа хода (INV-S2): и `POST /api/message`, и `Host.submit`
 * идут сюда — второй путь исполнения хода отсутствует.
 */
export async function submitTurnFromHost(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  text: string,
  opts: WebTurnOptions = {},
  allowSteer = false,
): Promise<SubmitOutcome> {
  const parsed = validatePost(s, {
    text,
    images: opts.images ?? [],
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    ...(opts.display ? { display: opts.display } : {}),
    ...(opts.clientId ? { clientId: opts.clientId } : {}),
    ...(opts.clientTz ? { clientTz: opts.clientTz } : {}),
  });
  if ("error" in parsed) return { ok: false, status: parsed.status, error: parsed.error };
  return dispatchTurn(s, parsed, opts.init === true, allowSteer);
}


