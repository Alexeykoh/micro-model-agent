// REST-хендлеры поверхности `/api/sessions*` `mma web` (вынесены из config-api).
// Без менеджера/без `create` — пробел wiring: такие точки отвечают 503, не крашатся.
// Auth и same-origin — выше в `server.ts`.
import type { IncomingMessage, ServerResponse } from "node:http";
import { handleSessionItem } from "./session-item";
import { readBody, requestError, sendJson } from "../util";
import { parseJsonBody, readJsonBody } from "../http/body";
import { isSessionBusy, pushState } from "./session-status";
import { cancelPendingQuestions } from "./prompt-io";
import { inWorkspace } from "./project-scope";
import { emitSessions, sessionList } from "./session-list";
import {
  type SessionStore,
  type RuntimeState,
  type HttpTransport,
  type SseTransport,
  type WorkspaceStore,
  type WebUiWiring,
} from "../state";

export { emitSessions } from "./session-list";

/** Входы хендлеров `/api/sessions*`: сессии + workspace (фильтр по проекту). */
type SessionsState = SessionStore &
  RuntimeState &
  HttpTransport &
  SseTransport &
  Pick<WorkspaceStore, "workspace"> &
  Pick<WebUiWiring, "skills">;

/** `GET /api/sessions` — список сессий (id/имя/обновление/модель/счёт/проект). */
export function handleSessionsGet(res: ServerResponse, s: SessionsState): void {
  if (!s.sessionManager) {
    sendJson(res, 503, { error: "sessions_unavailable" });
    return;
  }
  sendJson(res, 200, { sessions: sessionList(s) });
}

/**
 * `POST /api/sessions {name?}` — новая сессия.
 *
 * Настоящий `SessionManager.create` заодно делает её активной, чтобы UI открыл
 * вкладку и SSE наполнил ленту. Менеджер без `create` (или без менеджера) —
 * пробел сервера: отвечаем 503.
 */
export function handleSessionCreate(
  req: IncomingMessage,
  res: ServerResponse,
  s: SessionsState,
): void {
  const manager = s.sessionManager;
  if (!manager || typeof manager.create !== "function") {
    sendJson(res, 503, { error: "sessions_unavailable" });
    return;
  }
  const create = manager.create.bind(manager);
  readBody(req, s.maxBodyBytes)
    .then((raw) => {
      let name: string | undefined;
      if (raw.trim()) {
        const rec = parseJsonBody(raw);
        if (!rec) {
          sendJson(res, 400, { error: "invalid JSON" });
          return;
        }
        if (typeof rec.name === "string" && rec.name.trim()) name = rec.name.trim();
      }
      try {
        const meta = create(name);
        // План следует за сессией: новая — без плана, трекер сбрасывается.
        try {
          s.execModule?.switchSession(meta.id);
        } catch {
          // fail-open: сессия создана, план остался как был
        }
        emitSessions(s);
        sendJson(res, 201, {
          ok: true,
          session: {
            id: meta.id,
            name: meta.name,
            createdAt: meta.createdAt,
            updatedAt: meta.updatedAt,
            messageCount: meta.messageCount,
            model: meta.model,
          },
        });
      } catch {
        sendJson(res, 500, { error: "create_failed" });
      }
    })
    .catch((err: unknown) => {
      requestError(req, res, err);
    });
}

/** `POST /api/sessions/activate {id}` — переключить активную сессию. */
export function handleSessionActivate(
  req: IncomingMessage,
  res: ServerResponse,
  s: SessionsState,
): void {
  if (!s.sessionManager) {
    sendJson(res, 503, { error: "sessions_unavailable" });
    return;
  }
  const manager = s.sessionManager;
  readJsonBody(req, s.maxBodyBytes)
    .then((rec) => {
      if (!rec) {
        sendJson(res, 400, { error: "invalid JSON" });
        return;
      }
      const id = typeof rec.id === "string" ? rec.id : "";
      if (!id) {
        sendJson(res, 400, { error: "missing id" });
        return;
      }
      const meta = manager.get(id);
      if (!meta) {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      // Чужая сессия (другой `projectDir`) — не «нет такой», а «сюда нельзя»:
      // иначе вкладка из прошлого проекта активировала бы чужой контекст.
      if (!inWorkspace(meta, s.workspace)) {
        sendJson(res, 403, { error: "foreign_project" });
        return;
      }
      try {
        manager.setActive(id);
      } catch {
        sendJson(res, 404, { error: "not_found" });
        return;
      }
      // План следует за сессией: трекер переключается на план этой сессии
      // (или пустеет). Пуш обязателен: клиент вызывает `ensureTabState` ДО
      // активации и на кэшированном снапшоте выходит раньше, так что без
      // события `state` сайдбар остаётся с планом прошлой вкладки.
      try {
        s.execModule?.switchSession(id);
      } catch {
        // fail-open: сессия переключена, план остался как был
      }
      emitSessions(s);
      pushState(s, id);
      sendJson(res, 200, { ok: true });
    })
    .catch((err: unknown) => {
      requestError(req, res, err);
    });
}

/**
 * `POST /api/sessions/deactivate` — закрыта последняя вкладка: сброс
 * серверно-активной сессии, чтобы следующий ход и перезагрузка не ушли в
 * закрытый контекст. Idle-раннер выгружается (контекст не «висит»); бегущую/
 * queued сессию не трогаем — её ход может завершаться. Идемпотентно.
 */
export function handleSessionDeactivate(res: ServerResponse, s: SessionsState): void {
  if (!s.sessionManager) {
    sendJson(res, 503, { error: "sessions_unavailable" });
    return;
  }
  let prev: string | null = null;
  try {
    prev = s.sessionManager.getActive();
  } catch {
    prev = null;
  }
  try {
    s.sessionManager.clearActive?.();
  } catch {
    /* best-effort */
  }
  // План следует за сессией: вкладок не осталось — трекер пустеет.
  try {
    s.execModule?.switchSession(null);
  } catch {
    /* fail-open */
  }
  // Контекст закрытой сессии больше не нужен: выгружаем только простаивающий
  // раннер (бегущий/queued оставляем — дренаж завершит ход).
  if (prev && !isSessionBusy(s, prev)) {
    s.pool.drop(prev);
  }
  // Вопрос, ждущий ответа, снимаем: вкладка закрыта — спрашивать некому
  // (аудит §6.8).
  if (prev) cancelPendingQuestions(s, prev);
  emitSessions(s);
  pushState(s);
  sendJson(res, 200, { ok: true });
}

/**
 * `DELETE /api/sessions/:id` — удалить сессию.
 *
 * Гард: АКТИВНУЮ удалять нельзя (409 `active_session`) — иначе агент останется
 * указывать на исчезнувший файл посреди хода; UI сначала переключается.
 * Чужие id — 404.
 */
export function handleSessionDelete(res: ServerResponse, id: string, s: SessionsState): void {
  if (!s.sessionManager) {
    sendJson(res, 503, { error: "sessions_unavailable" });
    return;
  }
  // Чужой проект — 404, а не удаление: store общий на все workspace, и id,
  // утёкший/подобранный, не должен сносить историю другого проекта.
  const meta = id ? s.sessionManager.get(id) : null;
  if (!meta || !inWorkspace(meta, s.workspace)) {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  if (s.sessionManager.getActive() === id) {
    sendJson(res, 409, { error: "active_session" });
    return;
  }
  // Per-session очередь: бегущую или стоящую в очереди сессию удалять нельзя —
  // иначе дренаж останется с владельцем-призраком. Клиент сначала переключается
  // / дожидается конца хода (тот же гард, что у активной).
  if (isSessionBusy(s, id)) {
    sendJson(res, 409, { error: "session_busy" });
    return;
  }
  try {
    s.sessionManager.delete(id);
  } catch {
    sendJson(res, 404, { error: "not_found" });
    return;
  }
  // Раннер простаивающей сессии больше не нужен: контекст/трекер выгружаются,
  // файлы слота остаются — следующий ход поднимет свежего из стора.
  // Сюда доходят только полностью idle сессии (бегущие/queued — 409 выше).
  s.pool.drop(id);
  delete s.sessionUsage[id];
  s.subagentRuns.forgetSession(id);
  // Форк скиллов сессии больше не нужен — реестр шаблона не должен расти.
  s.skills?.dropSession?.(id);
  // План следует за сессией: слот удалённой сессии не оставляем мусором.
  try {
    s.execModule?.forgetSession(id);
  } catch {
    /* best-effort */
  }
  emitSessions(s);
  sendJson(res, 200, { ok: true });
}

/**
 * Диспатч роутов `/api/sessions*`. Возвращает, обработан ли запрос, чтобы
 * `server.ts` держал плоскую цепочку без дубля парсинга путей.
 */
export function handleSessionsApi(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  s: SessionsState,
): boolean {
  const p = reqUrl.pathname;
  if (p === "/api/sessions" && req.method === "GET") {
    handleSessionsGet(res, s);
    return true;
  }
  if (p === "/api/sessions" && req.method === "POST") {
    handleSessionCreate(req, res, s);
    return true;
  }
  if (p === "/api/sessions/activate" && req.method === "POST") {
    handleSessionActivate(req, res, s);
    return true;
  }
  if (p === "/api/sessions/deactivate" && req.method === "POST") {
    handleSessionDeactivate(res, s);
    return true;
  }
  return handleSessionItem(req, res, p, s, (id) => handleSessionDelete(res, id, s));
}
