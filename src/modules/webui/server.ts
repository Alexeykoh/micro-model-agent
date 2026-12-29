// HTTP + SSE + REST транспорт `mma web` (app-слой отделён от listen ради тестов).
/**
 * `handleRequest` — чистый app-слой на явном `WebUiState`, чтобы тесты гоняли
 * его герметично (правило #13: создание app отдельно от `listen()`).
 * `startServer`/`stopServer` по умолчанию — ленивое процесс-глобальное состояние
 * для CLI. Транспортные хелперы — в `./util`.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createWebUiState, type WebUiState, type WebUiAssets } from "./state";
import { listenError } from "./listen-error";
import { displayUrl } from "./display-url";
import { handleDaemonApi } from "./daemon-api";
import { sessionStatus } from "./session/session-status";
import { handleEvents } from "./events-stream";
import {
  checkAuth,
  hostAllowed,
  isLoopbackBind,
  sameOrigin,
  sendJson,
  SECURITY_HEADERS,
} from "./util";
import { handleAuthRoute } from "./auth-route";
import { isDocumentNavigation, sendLoginPage, sendLoginScript } from "./login-page";
import { handleMessagePost } from "./session/turn-post";
import { handleDlpPreviewPost } from "./session/dlp-preview-api";
import { handleQueueCancel, handleQueueStart, handleQueueEdit, handleQueueGet } from "./session/queue-api";
import { handleSteerGet } from "./session/steer-events";
import { handleUiActionRoute } from "./ui-action-api";
import { handleCommandPost, handleInterruptPost, handleIndexPost, handlePausePost } from "./chat/actions-api";
import { handleConfigGet, handleConfigPost, handleModelsGet } from "./settings/config-api";
import { handleI18nGet } from "./i18n/i18n-api";
import { webCommandList } from "./chat/commands";
import { handleAnswerPost } from "./session/answer-api";
import { handleSessionsApi } from "./session/sessions-api";
import { handleLspGet, handleMcpCreate, handleSettingsApi } from "./settings/settings-api";
import { handleMcpList } from "./settings/mcp-list";
import { handleProvidersApi } from "./settings/providers-api";
import { handleFileApi } from "./file/file-api";
import { handleFilesApi } from "./file/files-api";
import { handleProcessesApi } from "./process/processes-api";
import { handleSearchApi } from "./file/search-api";
import { handleGitApi } from "./git/git-api";
import { handleGitActionPost, handleGitApprovePost } from "./git/actions-api";
import { handleSetupApi } from "./settings/setup-api";
import { handleLspDoctorGet, handleLspCheckPost, handleLspCheckChangedPost, handleLspDoctorPost } from "./lsp/lsp-api";
import { readJsonBody } from "./http/body";
import { handleUpdatePost } from "./chat/update-api";
import { handleToolsGet, handleToolsPost } from "./settings/tools-api";
import { apiGuardFor, filterResponse } from "../../runtime/egress";
import { serveStatic } from "./static-assets";
import { handleFaviconGet } from "./favicon";
import { readEnv } from "../../config/env";
export { tryOpenBrowser } from "./util"; // реэкспорт для CLI

/** Точные роуты `METHOD путь` (правило #17: карта хендлеров, без `if`). */
const API_ROUTES: Record<string, (req: IncomingMessage, res: ServerResponse, s: WebUiState) => void> = {
  "GET /api/state": async (req, res, s) => {
    // `?session=<id>` — сайдбар вкладки строится от ЕЁ сессии, не от
    // серверно-активной (иначе переключение вкладок показывает чужие данные).
    let sessionId: string | undefined;
    try {
      const sid = new URL(req.url ?? "/", "http://localhost").searchParams.get("session");
      if (sid) sessionId = sid;
    } catch {
      /* битый URL — активная сессия */
    }
    sendJson(res, 200, {
      ...sessionStatus(s),
      state: (await s.bridge?.getState?.(sessionId)) ?? null,
    });
  },
  "POST /api/message": (req, res, s) => handleMessagePost(req, res, s),
  "POST /api/dlp/preview": (req, res, s) => handleDlpPreviewPost(req, res, s),
  "POST /api/queue/cancel": (req, res, s) => handleQueueCancel(req, res, s),
  "POST /api/queue/start": (req, res, s) => handleQueueStart(req, res, s),
  "POST /api/queue/edit": (req, res, s) => handleQueueEdit(req, res, s),
  "GET /api/queue": (req, res, s) => handleQueueGet(req, res, s),
  "GET /api/steer": (req, res, s) => handleSteerGet(req, res, s),
  "POST /api/ui/action": (req, res, s) => handleUiActionRoute(req, res, s),
  "GET /api/config": (_req, res, s) => handleConfigGet(res, s),
  "POST /api/config": (req, res, s) => handleConfigPost(req, res, s),
  "POST /api/answer": (req, res, s) => handleAnswerPost(req, res, s),
  "GET /api/i18n": (_req, res, s) => handleI18nGet(res, s),
  "GET /api/tools": (req, res, s) => handleToolsGet(req, res, s),
  "POST /api/tools": (req, res, s) => void handleToolsPost(req, res, s),
  "GET /api/commands": (_req, res) => {
    sendJson(res, 200, { commands: webCommandList() });
  },
  "GET /api/models": (req, res, s) => handleModelsGet(req, res, s),
  "POST /api/command": (req, res, s) => handleCommandPost(req, res, s),
  "POST /api/interrupt": (req, res, s) => handleInterruptPost(req, res, s),
  "POST /api/pause": (req, res, s) => handlePausePost(req, res, s),
  "POST /api/index": (_req, res, s) => handleIndexPost(res, s),
  "POST /api/update": (_req, res, s) => handleUpdatePost(res, s),
  "POST /api/mcp": (req, res, s) => handleMcpCreate(req, res, s),
  "POST /api/git/approve": (req, res, s) => handleGitApprovePost(req, res, s),
  "POST /api/git/action": (req, res, s) => handleGitActionPost(req, res, s),
  "GET /api/mcp": (_req, res, s) => handleMcpList(res, s),
  "GET /api/favicon": (_req, res, s) => handleFaviconGet(res, s),
  "GET /api/lsp": (_req, res, s) => handleLspGet(res, s),
  "GET /api/lsp/doctor": (_req, res, s) => handleLspDoctorGet(res, s),
  "POST /api/lsp/doctor": (_req, res, s) => handleLspDoctorPost(res, s),
  "POST /api/lsp/check": (req, res, s) => void readJsonBody(req, s.maxBodyBytes).then((body) => handleLspCheckPost(body, res, s)),
  "POST /api/lsp/check-changed": (_req, res, s) => handleLspCheckChangedPost(res, s),
};

/** Префикс-группы диспатча; после точной таблицы, каждая сообщает, обработала ли. */
type ApiGroup = (req: IncomingMessage, res: ServerResponse, reqUrl: URL, s: WebUiState) => boolean;
const API_GROUPS: ApiGroup[] = [handleSetupApi, handleSessionsApi, handleSettingsApi, handleProvidersApi, handleFileApi, handleFilesApi, handleSearchApi, handleGitApi, handleProcessesApi];

/** REST-хендлер `/api/*`; auth + same-origin уже проверены. */
function handleApi(req: IncomingMessage, res: ServerResponse, reqUrl: URL, s: WebUiState): void {
  // Daemon-режим: браузерные маршруты обслуживает адаптер (W4).
  if (s.daemon) {
    void handleDaemonApi(req, res, reqUrl, s);
    return;
  }
  const route = API_ROUTES[`${req.method} ${reqUrl.pathname}`];
  if (route) {
    route(req, res, s);
    return;
  }
  for (const group of API_GROUPS) {
    if (group(req, res, reqUrl, s)) return;
  }
  sendJson(res, 404, { error: "not found" });
}

/**
 * Точка входа запросов: SSE, статика, `/js`-модули, `/api/*`, иначе 404.
 * Auth обязателен и для SSE-потока, и для API; same-origin — для пишущих.
 */
export function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  assets: WebUiAssets,
  s: WebUiState,
): void {
  const rawHost = req.headers.host || s.host;
  // `Host` — клиентский ввод: не пускаем имена вне allowlist (DNS rebinding).
  if (!hostAllowed(rawHost, [s.host, readEnv("WEBUI_HOST")])) {
    sendJson(res, 400, { error: "bad host" });
    return;
  }
  let reqUrl: URL;
  try {
    reqUrl = new URL(req.url || "/", `http://${rawHost}`);
  } catch {
    // Битый/враждебный `Host` (или URL абсолютной формы): не роняем листенер —
    // отвергаем запрос.
    sendJson(res, 400, { error: "bad request" });
    return;
  }

  // Security-заголовки на всех ответах (CSP, фрейминг, MIME, referrer).
  for (const [key, value] of Object.entries(SECURITY_HEADERS)) {
    res.setHeader(key, value);
  }

  // Общий предохранитель: кривой `%`-escape в параметрическом пути бросает
  // `URIError` из `decodeURIComponent`. Раньше это не ловилось и роняло
  // листенер; теперь это 400, а прочие сбои — 500 (сокет не рвём).
  try {
    routeRequest(req, res, reqUrl, assets, s);
  } catch (err) {
    if (res.headersSent) {
      try {
        res.end();
      } catch {
        /* ответ уже закрыт */
      }
      return;
    }
    if (err instanceof URIError) sendJson(res, 400, { error: "bad request" });
    else sendJson(res, 500, { error: "internal error" });
  }
}

/** Маршрутизация запроса после проверок `Host` и security-заголовков. */
function routeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  assets: WebUiAssets,
  s: WebUiState,
): void {
  // Login-эндпоинт доступен до auth-гейта: форму шлёт ещё не вошедший браузер.
  if (reqUrl.pathname === "/api/auth") {
    if (handleAuthRoute(req, res, reqUrl, s)) return;
  }
  if (reqUrl.pathname === "/login.js" && s.token) {
    sendLoginScript(res);
    return;
  }

  // Auth-гейт: `?token=` не принимается — только заголовок или cookie.
  if (!checkAuth(req, s)) {
    // Document-навигация получает форму входа; API/SSE/статика — 401.
    if (isDocumentNavigation(req, reqUrl)) sendLoginPage(res);
    else sendJson(res, 401, { error: "unauthorized" });
    return;
  }

  if (reqUrl.pathname === "/events") {
    handleEvents(req, filterResponse(res, apiGuardFor(s, req.socket.remoteAddress), "sse"), s);
    return;
  }

  // Статика (документ, стили, скрипты) — после auth, с security-заголовками.
  if (serveStatic(req, res, reqUrl, assets, s)) {
    return;
  }

  if (reqUrl.pathname.startsWith("/api/")) {
    if (!sameOrigin(req, reqUrl)) {
      sendJson(res, 403, { error: "cross-origin requests are not allowed" });
      return;
    }
    handleApi(req, filterResponse(res, apiGuardFor(s, req.socket.remoteAddress), "json"), reqUrl, s);
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain" });
  res.end("Not found");
}
let defaultState: WebUiState | null = null;

/** Ленивое процесс-глобальное состояние для вызовов без явного. */
function getDefaultState(): WebUiState {
  if (!defaultState) defaultState = createWebUiState();
  return defaultState;
}

/**
 * Стартует HTTP-сервер на хосте/порту состояния (порт — env `MMA_WEBUI_PORT`).
 * Не-loopback без токена — отказ. Резолвится публичным URL.
 */
export function startServer(
  assets: WebUiAssets,
  s: WebUiState = getDefaultState(),
): Promise<string> {
  if (s.server) return Promise.resolve(s.url);
  if (s.starting) return s.starting;
  if (!isLoopbackBind(s.host) && !s.token) {
    return Promise.reject(new Error(`refusing to bind ${s.host} without a token (non-loopback)`));
  }
  const desired = Number(readEnv("WEBUI_PORT")) || 0;
  s.starting = new Promise<string>((resolve, reject) => {
    const srv = createServer((req, res) => handleRequest(req, res, assets, s));
    srv.on("error", (err) => {
      s.starting = null;
      reject(listenError(err, s.host, desired));
    });
    srv.listen(desired, s.host, () => {
      s.server = srv;
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : desired;
      s.url = displayUrl(s.host, port);
      s.starting = null;
      resolve(s.url);
    });
  });
  return s.starting;
}

/** Останавливает сервер: дроп клиентов, закрытие, сброс busy-флагов. */
export function stopServer(s: WebUiState = getDefaultState()): void {
  for (const client of s.clients) {
    try {
      client.end();
    } catch {
      /* best-effort чистка */
    }
  }
  s.clients.clear();
  if (s.server) {
    try {
      s.server.close();
    } catch {
      /* best-effort чистка */
    }
    s.server = null;
  }
  s.starting = null;
  s.busy = false;
  s.agentRunning = false;
  s.pool.clear();
  s.lastPostTs.clear();
}
