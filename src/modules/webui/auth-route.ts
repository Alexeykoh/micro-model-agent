// `POST /api/auth`: вход по токену → HttpOnly-cookie + 303 на `/`.
//
// Отдельный маршрут вне общего auth-гейта: форму логина должен уметь прислать
// ещё не аутентифицированный браузер. Токен в ответе/`Location` не появляется.
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  isSecureRequest,
  sameOrigin,
  setAuthCookie,
  tokenMatches,
  type AuthState,
} from "./auth";
import { readBody, requestError, sendJson } from "./util";
import { sendLoginPage } from "./login-page";

/** Максимальный размер form-тела логина: токен короткий, больше не нужно. */
const AUTH_BODY_CAP = 8 * 1024;

/** Состояние, нужное маршруту логина. */
export type AuthRouteState = AuthState & { maxBodyBytes: number };

/**
 * Обрабатывает `/api/auth`. Возвращает `false`, если auth не активен (loopback
 * без токена) — тогда роут считается несуществующим.
 */
export function handleAuthRoute(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  s: AuthRouteState,
): boolean {
  if (!s.token) return false;
  if (req.method !== "POST") {
    sendJson(res, 405, { error: "method not allowed" });
    return true;
  }
  // Браузер может прислать `Origin: null` (приватный режим, расширение,
  // opaque-контекст). Для логина это безопасно: единственный эффект — cookie
  // с уже предъявленным токеном; реальный кросс-сайт по-прежнему 403.
  if (!sameOrigin(req, reqUrl) && req.headers.origin !== "null") {
    sendJson(res, 403, { error: "cross-origin requests are not allowed" });
    return true;
  }
  readBody(req, Math.min(s.maxBodyBytes, AUTH_BODY_CAP))
    .then((raw) => {
      const token = new URLSearchParams(raw).get("token");
      if (!tokenMatches(token, s)) {
        sendLoginPage(res, { error: true });
        return;
      }
      setAuthCookie(res, s, { secure: isSecureRequest(req) });
      res.writeHead(303, { Location: "/", "Cache-Control": "no-store" });
      res.end();
    })
    .catch((err: unknown) => requestError(req, res, err));
  return true;
}
