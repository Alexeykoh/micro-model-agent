/**
 * Аутентификация и заголовки безопасности `mma web` (правило ≤300 строк).
 *
 * Вынесено из `util.ts`: токен-auth (заголовок/кука), HttpOnly-кука логина,
 * same-origin проверка и статические security-заголовки. `?token=` не
 * принимается: токен не должен попадать в URL.
 */
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Сравнение строк за константное время; разные длины коротко замыкаются (timingSafeEqual бросает). */
function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Имя HttpOnly-куки, несущей веб-токен для GET-навигаций. */
const AUTH_COOKIE = "mma_web_auth";

/** Срок жизни auth-куки (7 дней): персистентный вход, но не вечный. */
export const AUTH_COOKIE_MAX_AGE_S = 7 * 24 * 60 * 60;

/**
 * Запрос пришёл по HTTPS. Доверяем только TLS-сокету: `x-forwarded-proto`
 * без явной настройки reverse-proxy подделывается клиентом и не делает
 * соединение защищённым.
 */
export function isSecureRequest(req: IncomingMessage): boolean {
  const encrypted = (req.socket as { encrypted?: boolean } | undefined)?.encrypted;
  return encrypted === true;
}

/** Читает значение куки из сырого заголовка `Cookie:`; битые кодировки дают null. */
function cookieValue(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) {
      const raw = part.slice(eq + 1).trim();
      try {
        return decodeURIComponent(raw);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Заголовки безопасности веб-поверхности (аудит §6.1): фрейминг, MIME-sniffing,
 * referrer и CSP.
 *
 * `script-src` ограничен `'self'`: bootstrap темы и splash-failsafe вынесены
 * в `/theme.js`, чтобы не ослаблять CSP инлайн-скриптами.
 */
export const SECURITY_HEADERS: Record<string, string> = {
  "Content-Security-Policy": [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com data:",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "object-src 'none'",
  ].join("; "),
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
};

/** Loopback-имена/адреса, которые допустимы в `Host` всегда. */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0:0:0:0:0:0:0:1"]);

/**
 * Достаёт хост из заголовка `Host` (с портом, IPv6 в скобках) в нижнем
 * регистре. Порт отбрасывается; для IPv6 без скобок весь литерал — хост.
 */
export function normalizeHostHeader(raw: string | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return null;
  if (trimmed.startsWith("[")) {
    const end = trimmed.indexOf("]");
    return end > 0 ? trimmed.slice(0, end + 1) : null;
  }
  const colons = (trimmed.match(/:/g) ?? []).length;
  if (colons === 0) return trimmed;
  // Один `:` — host:port; больше — IPv6-литерал без скобок.
  return colons === 1 ? trimmed.split(":")[0] ?? null : trimmed;
}

/** Literal-IP в `Host`: не имя, поэтому DNS rebinding через него невозможен. */
function isIpLiteral(host: string): boolean {
  if (host.startsWith("[") && host.endsWith("]")) return true;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(host)) return true;
  return host.includes(":") && /^[0-9a-f:.]+$/i.test(host);
}

/**
 * Allowlist `Host` (анти-DNS-rebinding). Разрешены loopback-имена/адреса,
 * literal-IP (LAN/Docker) и хост, на котором реально слушаем (`configured`,
 * включая `WEBUI_HOST`). Имя вида `evil.example` — отказ, даже если оно
 * резолвится в 127.0.0.1: браузер пришлёт именно его в `Host`.
 */
export function hostAllowed(raw: string | undefined, configured: Array<string | undefined>): boolean {
  const host = normalizeHostHeader(raw);
  if (!host) return false;
  if (LOOPBACK_HOSTS.has(host) || isIpLiteral(host)) return true;
  for (const value of configured) {
    const next = normalizeHostHeader(value);
    if (next && next === host) return true;
  }
  return false;
}

/** Узкий срез состояния для auth-проверок: только токен. */
export interface AuthState {
  token: string | null | undefined;
}

/**
 * True для loopback-биндинга (включая IPv6 в скобках). Такой сервер не
 * генерирует токен и не требует входа: защита — `Host` allowlist, same-origin
 * мутаций и отсутствие CORS.
 */
export function isLoopbackBind(host: string): boolean {
  const h = host.trim().toLowerCase();
  return (
    h === "127.0.0.1" ||
    h === "localhost" ||
    h === "::1" ||
    h === "[::1]" ||
    h === "0:0:0:0:0:0:0:1"
  );
}

/** Токен нужен: non-loopback бинд или явно заданный (`--token`/env). */
export function needsAuthToken(host: string, explicit?: string | null): boolean {
  return Boolean(explicit) || !isLoopbackBind(host);
}

/** Сравнение предъявленного токена с настроенным (константное время). */
export function tokenMatches(value: string | null | undefined, s: AuthState): boolean {
  const expected = s.token;
  if (typeof value !== "string" || !expected) return false;
  return safeEqual(value, expected);
}

/**
 * Токен-auth HTTP-поверхностей: заголовок `x-mma-token` или HttpOnly-кука.
 * `?token=` не принимается — токен в URL запрещён. Без токена (loopback) —
 * разрешено.
 */
export function checkAuth(req: IncomingMessage, s: AuthState): boolean {
  if (!s.token) return true;
  const header = req.headers["x-mma-token"];
  if (tokenMatches(Array.isArray(header) ? header[0] : header, s)) return true;
  const cookie = cookieValue(req.headers.cookie, AUTH_COOKIE);
  return tokenMatches(cookie, s);
}

/**
 * Выдаёт браузеру same-site куку с токеном, чтобы plain-навигация
 * `<a target="_blank" href="/api/file?...">` (не умеющая ставить заголовок
 * `x-mma-token`) всё равно аутентифицировалась. `SameSite=Strict` — кросс-сайт
 * запрос её никогда не несёт, так что CSRF-поверхности не добавляется.
 */
export function setAuthCookie(
  res: ServerResponse,
  s: AuthState,
  opts: { secure?: boolean } = {},
): void {
  if (!s.token) return;
  const parts = [
    `${AUTH_COOKIE}=${encodeURIComponent(s.token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${AUTH_COOKIE_MAX_AGE_S}`,
  ];
  // Secure только по HTTPS: на plain-loopback браузер отбросил бы такую куку.
  if (opts.secure) parts.push("Secure");
  res.setHeader("Set-Cookie", parts.join("; "));
}

/** Отклоняет кросс-доменные записи из браузера (CSRF-закалка). */
export function sameOrigin(req: IncomingMessage, reqUrl: URL): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // curl / same-origin GET
  try {
    return new URL(String(origin)).host === reqUrl.host;
  } catch {
    return false;
  }
}
