// Оркестрация ходов `mma web`: сабмиты, per-session слоты, очереди, дренаж.
// Вынесено из `util.ts` (правило #1: ≤300 строк/файл). В `util.ts` остаются
// чистый транспорт (auth, тела, JSON, ошибки) и `tryOpenBrowser`.
//
// Web ВСЕГДА идёт через per-session раннер (`SessionRunner`): legacy-путь
// однo-сессионного main-агента удалён. Главный агент обслуживает только CLI/REPL
// (и хост-команды/плагины), не ходы браузера.
import type { IncomingMessage, ServerResponse } from "node:http";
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
import { makeForwarder } from "./forward";
import { makeRunAgent } from "./run-agent";
import { activeSessionOf, extractSessionId, validatePost } from "./session-post";
import type { HostBridgeSubmitOptions } from "../../types";
import type { SessionRunner } from "../../../core/bootstrap/session-runner";
import { beginEgressTurn, endEgressTurn } from "../../security/data-policy/turn-journal";
import { attachEgressTurn } from "./egress-turn";
import { readBody, requestError, scrubError, sendJson, parseMessageBody } from "../util";
import type { ClientTz } from "../../../core/prompt-facts";
import { t } from "../../../i18n/index";
import { applyInitContext } from "../../onboarding/init-run";

/** Внутренний флаг веб-команды `/init`: ход с ограничениями онбординга. */
export type WebTurnOptions = HostBridgeSubmitOptions & { init?: boolean };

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
  runRunnerTurn(s, runner, text, images, sessionId, token, init);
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
  if (restoreInit) void turn.finally(restoreInit).catch(() => {});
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
    }
  | { ok: false; status: number; error: string };

/**
 * Диспатчит валидное сообщение: в очередь занятого слота или сразу в ход.
 * Проверка занятости и резерв/постановка — синхронно, без await между:
 * иначе два конкурентных POST в одну сессию оба выиграют слот.
 */
function dispatchTurn(
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
  parsed: { text: string; images: string[]; target: string; clientTz?: ClientTz },
  init: boolean,
): SubmitOutcome {
  const { text, images, target, clientTz } = parsed;
  if (clientTz) s.pool.setClientTz(target, clientTz);
  if (s.pool.isBusy(target) && init) return { ok: false, status: 409, error: "busy" };
  if (s.pool.isBusy(target)) {
    const queued = s.pool.enqueue(target, text, images, target);
    if (queued === null) return { ok: false, status: 429, error: "queue_full" };
    pushState(s, target);
    return {
      ok: true,
      sessionId: target,
      queued: s.pool.totalQueued(),
      queuedForSession: s.pool.queueLen(target),
      id: queued.id,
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
): Promise<SubmitOutcome> {
  const parsed = validatePost(s, {
    text,
    images: opts.images ?? [],
    ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
    ...(opts.clientTz ? { clientTz: opts.clientTz } : {}),
  });
  if ("error" in parsed) return { ok: false, status: parsed.status, error: parsed.error };
  return dispatchTurn(s, parsed, opts.init === true);
}

export function handleMessagePost(
  req: IncomingMessage,
  res: ServerResponse,
  s: SessionStore & RuntimeState & ConfigStore & HttpTransport & SseTransport & WorkspaceStore,
): void {
  readBody(req, s.maxBodyBytes)
    .then(async (raw) => {
      const body = parseMessageBody(raw);
      if ("error" in body) {
        // Пустой ввод — no-op с локализованной подсказкой, без LLM-вызова.
        if (body.error === "empty") {
          sendJson(res, 200, { ok: true, noop: true, notice: t("web.message_empty") });
          return;
        }
        sendJson(res, 400, { error: body.error });
        return;
      }
      // Троттл — на сессию, а не на процесс: параллельные вкладки не должны
      // отвергать друг друга (аудит §6.9). Цель резолвится без записи
      // состояния: точную проверку делает `validatePost` в хосте.
      const target = extractSessionId(raw) ?? activeSessionOf(s) ?? "";
      if (target && s.minPostIntervalMs > 0) {
        const last = s.lastPostTs.get(target) ?? 0;
        if (Date.now() - last < s.minPostIntervalMs) {
          sendJson(res, 429, { error: "rate_limited" });
          return;
        }
        s.lastPostTs.set(target, Date.now());
      }
      const opts = {
        ...(body.images.length ? { images: body.images } : {}),
        ...(target ? { sessionId: target } : {}),
        ...(body.clientTz ? { clientTz: body.clientTz } : {}),
      };
      // Один и тот же вход хода: через `Host` (боевая поверхность) или
      // напрямую в `submitTurnFromHost`, если хост не собран (тесты/стабы).
      const outcome = s.bridge
        ? ((await s.bridge.submit(body.text, opts)) as SubmitOutcome)
        : await submitTurnFromHost(s, body.text, opts);
      sendOutcome(res, outcome);
    })
    .catch((err: unknown) => {
      requestError(req, res, err);
    });
}

/** Единый маппинг исхода хода в HTTP (пустой ввод — no-op с подсказкой). */
function sendOutcome(res: ServerResponse, outcome: SubmitOutcome): void {
  if (outcome.ok) {
    sendJson(res, 202, {
      ok: true,
      sessionId: outcome.sessionId,
      ...(outcome.queued !== undefined ? { queued: outcome.queued } : {}),
      ...(outcome.queuedForSession !== undefined
        ? { queuedForSession: outcome.queuedForSession }
        : {}),
      ...(outcome.id ? { id: outcome.id } : {}),
    });
    return;
  }
  if (outcome.error === "empty") {
    sendJson(res, 200, { ok: true, noop: true, notice: t("web.message_empty") });
    return;
  }
  sendJson(res, outcome.status, { error: outcome.error });
}
