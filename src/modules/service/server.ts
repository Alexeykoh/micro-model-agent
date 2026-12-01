/**
 * HTTP-транспорт Agent Service API v1 (`node:http`).
 *
 * `GET /v1/health` и `GET /v1/ready` — liveness/readiness без auth (их дёргает
 * оркестратор), плюс discovery (`/v1/openapi.json`, `/v1/docs`) — описание
 * публичного контракта, а не данные тенанта. Остальные `/v1/*` требуют
 * bearer-токен, если он задан. Non-loopback bind без токена отвергается на
 * старте (спека §11).
 */
import { createServer as createHttpServer } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { t, runWithLocale } from "../../i18n/index";
import { defaultOutputBus } from "../../output";
import { errMsg } from "../../utils/error";
import { bearerOk, isLoopback, sendProblem } from "./http/respond";
import { authorizeRequest, auditAuthzDenial } from "./authz/guard";
import { resolveServiceTls, tlsPolicyError } from "./http/tls";
import { handleApi } from "./http/routes";
import { clearDetachedTimers } from "./api/detached-turns";
import { problem } from "./runtime/problem";
import { apiGuard, filterResponse } from "../../runtime/egress";
import type { AgentServiceState } from "./state";

/** Поднимает сервер; резолвит базовый URL после успешного bind. */
export async function startServiceServer(s: AgentServiceState): Promise<string> {
  const tls = resolveServiceTls(s.config.service);
  if (!isLoopback(s.host) && !s.token) {
    throw new Error(t("service.missing_token_nonloopback", { host: s.host }));
  }
  if (s.config.service.authz?.enforce) {
    if (!s.principalSecret) throw new Error(t("service.principal_secret_required"));
    if (Buffer.byteLength(s.principalSecret) < 32) {
      throw new Error(t("service.principal_secret_too_short"));
    }
  }
  if (!isLoopback(s.host)) {
    const policy = tlsPolicyError(tls);
    if (policy) throw new Error(policy);
  }
  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    void handleRequest(req, res, s);
  };
  const server = tls.options ? createHttpsServer(tls.options, handler) : createHttpServer(handler);
  s.server = server;
  return await new Promise<string>((resolve, reject) => {
    server.once("error", reject);
    server.listen(s.port, s.host, () => {
      const addr = server.address() as AddressInfo;
      s.port = addr.port;
      resolve(`${tls.scheme}://${s.host}:${addr.port}`);
    });
  });
}

/** Пути без bearer-аутентификации: пробы оркестратора + discovery контракта. */
const OPEN_PATHS = new Set([
  "/v1/health",
  "/v1/ready",
  "/healthz",
  "/readyz",
  "/v1/openapi.json",
  "/v1/docs",
]);

/** Диспатч одного запроса: открытый путь → bearer-чек → `/v1/*` → 404. */
async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  s: AgentServiceState,
): Promise<void> {
  const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
  res.setHeader("Cache-Control", "no-cache, no-transform");

  // E2: единая DLP-редакция REST и SSE (та же, что у web). Событие в логе
  // остаётся сырым (INV-D7) — фильтруется копия фрейма для клиента.
  const filtered = filterResponse(
    res,
    apiGuard({ config: s.config, workspace: s.deps.baseDir ?? process.cwd() }),
    reqUrl.pathname.endsWith("/events") || reqUrl.pathname.endsWith("/stream") ? "sse" : "json",
  );

  if (OPEN_PATHS.has(reqUrl.pathname)) {
    await dispatch(req, filtered, reqUrl, s);
    return;
  }
  if (!bearerOk(req, s.token)) {
    sendProblem(filtered, problem({ type: "validation", title: "unauthorized", status: 401 }));
    return;
  }
  if (!tenantOk(req, s)) {
    sendProblem(
      filtered,
      problem({ type: "tenantMismatch", title: "tenant does not match this process", status: 403 }),
    );
    return;
  }
  if (reqUrl.pathname.startsWith("/v1/")) {
    const authz = authorizeRequest(req, s, req.method ?? "GET", reqUrl.pathname);
    if (!authz.allowed) {
      auditAuthzDenial(authz.rejection.labels);
      sendProblem(
        filtered,
        problem({
          type: authz.rejection.type,
          title: authz.rejection.title,
          status: authz.rejection.status,
          detail: authz.rejection.detail,
        }),
      );
      return;
    }
    await dispatch(req, filtered, reqUrl, s);
    return;
  }
  sendProblem(
    filtered,
    problem({ type: "validation", title: "not found", status: 404, detail: reqUrl.pathname }),
  );
}

/**
 * Тенант запроса обязан совпадать с тенантом процесса (silo). Заголовок —
 * не источник правды: без него работаем под тенантом процесса, с чужим —
 * отказ, иначе один процесс обслуживал бы несколько тенантов (спека §10).
 */
function tenantOk(req: IncomingMessage, s: AgentServiceState): boolean {
  const header = req.headers["x-mma-tenant"];
  const requested = typeof header === "string" ? header.trim() : "";
  if (!requested) return true;
  return requested === s.tenant.tenantId;
}

/**
 * Вызов маршрута под страховкой: любая непойманная ошибка становится
 * `500 internal` problem+json, а не обрывом сокета и не падением процесса
 * (сервис живёт неделями, и упасть от кривого запроса нельзя).
 */
/**
 * Локаль запроса: `X-Mma-Locale` (split W9, спека §13). Клиент присылает её
 * на каждый запрос; неизвестное/пустое значение остаётся процесс-дефолтом.
 */
function requestLocale(req: IncomingMessage): string | undefined {
  const header = req.headers["x-mma-locale"];
  return typeof header === "string" && header.trim() ? header.trim() : undefined;
}

async function dispatch(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  s: AgentServiceState,
): Promise<void> {
  try {
    const locale = requestLocale(req);
    await (locale ? runWithLocale(locale, () => handleApi(req, res, reqUrl, s)) : handleApi(req, res, reqUrl, s));
  } catch (err) {
    if (res.headersSent) {
      res.end();
      return;
    }
    const detail = errMsg(err);
    defaultOutputBus.log("warn", "module:service", `request failed: ${reqUrl.pathname}: ${detail}`);
    sendProblem(res, problem({ type: "internal", title: "internal error", status: 500, detail }));
  }
}

/** Graceful stop: перестать принимать, разбудить ожидающих, сбросить пул/буферы. */
export function stopServiceServer(s: AgentServiceState): void {
  try {
    s.server?.close();
  } catch {
    /* сервер уже закрыт */
  }
  s.server = undefined;
  if (s.pruneTimer) clearInterval(s.pruneTimer);
  s.pruneTimer = undefined;
  for (const pending of s.pendingQuestions.values()) {
    if (pending.timer) clearTimeout(pending.timer);
    pending.resolve(undefined);
  }
  s.pendingQuestions.clear();
  s.clients.clear();
  s.readyRate.clear();
  s.readyCache = undefined;
  s.pool.clear();
  s.envelopes.clear();
  clearDetachedTimers(s);
}
