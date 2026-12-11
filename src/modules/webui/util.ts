// Транспортные хелперы сервера `mma web` (auth, тела, JSON, ошибки).
// Оркестрация ходов (сабмиты, слоты, очереди, дренаж) — в `./turns`.
/**
 * Вынесены из `server.ts`, чтобы каждый файл был сильно меньше бюджета 300 строк
 * (правило #1). Чистая обвязка запрос/ответ — без переходов состояния приложения.
 */
import { exec } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { errMsg } from "../../utils/error";

export {
  checkAuth,
  hostAllowed,
  isLoopbackBind,
  isSecureRequest,
  needsAuthToken,
  normalizeHostHeader,
  sameOrigin,
  SECURITY_HEADERS,
  setAuthCookie,
  tokenMatches,
} from "./auth";
export type { AuthState } from "./auth";
import { redactContextSecrets } from "../../core/api";
import type { SendMode } from "../../core/api/steer";
import { parseClientTz, type ClientTz } from "../../core/prompt-facts";
import { MAX_BODY_BYTES, bodyCapFor } from "./limits";
import { readEnv } from "../../config/env";
import { BodyTooLargeError, BodyOverloadedError, readBody as readBodyRaw } from "../../runtime/http-body";

// Тело и сетевые предикаты живут в нейтральном runtime-слое (их делят web и
// service); здесь — реэкспорт, чтобы внешние импорты web не менялись.
export { MAX_BODY_BYTES } from "./limits";
export { BodyTooLargeError } from "../../runtime/http-body";
export { isLoopback, isLoopbackAddress } from "../../runtime/net";

/** Жёсткий кап текста одного сообщения, независимый от капа тела транспорта. */
export const MAX_MESSAGE_CHARS = 32 * 1024;

/** Максимум картинок на сообщение (по дизайну ≤10). */
export const MAX_IMAGES = 10;

/** Максимум размера одного `data:image/...` URL: файл до 50 МБ после base64 (≈4/3) + заголовок. */
export const MAX_IMAGE_DATA_URL_BYTES = 70 * 1024 * 1024;

/**
 * Разрешённые форматы: только растр, который декодирует модель. SVG и прочее
 * векторное отсекаем здесь — иначе провайдер отвечает
 * `400 Failed to load image or audio file`, и картинка застревает в истории.
 */
const IMAGE_DATA_URL_RE = /^data:image\/(png|jpe?g|webp|gif|bmp);base64,/i;

/** JSON-ответ: статус + тело (единственный способ отдать JSON в webui). */
export function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

/**
 * Буферизует тело запроса до `cap`. На переполнении реджектит `BodyTooLargeError`
 * БЕЗ убийства сокета: вызывающий владеет ответом 413 и рвёт запрос только
 * после флаша ответа — иначе клиент получит socket error вместо 413.
 *
 * Механика чтения — в `runtime/http-body`; здесь добавляется кап маршрута:
 * сообщения принимают большие тела (картинки), остальные — 1 МБ.
 */
export function readBody(req: IncomingMessage, cap = MAX_BODY_BYTES): Promise<string> {
  const effectiveCap = Math.min(cap, bodyCapFor(req.method, requestPath(req)));
  return readBodyRaw(req, effectiveCap);
}

/** Путь запроса без query-строки. */
function requestPath(req: IncomingMessage): string {
  const raw = req.url || "/";
  const idx = raw.indexOf("?");
  return idx >= 0 ? raw.slice(0, idx) : raw;
}

/** Разобранное тело POST /api/message: текст, картинки, режим показа, пояс клиента. */
export type ParsedMessageBody =
  | { text: string; images: string[]; display: SendMode; clientId?: string; clientTz?: ClientTz }
  | { error: string };

/** Достаёт `{ text, images }` из распарсенного тела; битый JSON и пусто — разные ошибки. */
export function parseMessageBody(raw: string): ParsedMessageBody {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: "invalid JSON" };
  }
  const rec =
    typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  const text = (typeof rec.text === "string" ? rec.text : "").slice(0, MAX_MESSAGE_CHARS);
  const rawImages = Array.isArray(rec.images) ? rec.images : [];
  if (rawImages.length > MAX_IMAGES) return { error: "too many images" };
  const images: string[] = [];
  for (const img of rawImages) {
    if (typeof img !== "string" || !IMAGE_DATA_URL_RE.test(img)) {
      return { error: "invalid image" };
    }
    if (Buffer.byteLength(img, "utf8") > MAX_IMAGE_DATA_URL_BYTES) {
      return { error: "image too large" };
    }
    images.push(img);
  }
  if (text.trim().length === 0 && images.length === 0) return { error: "empty" };
  // Режим показа: неизвестное значение — явная ошибка, а не тихий фолбэк
  // (иначе клиент считает, что включил «в очередь + в чат», а сервер молчит).
  const display =
    rec.display === undefined || rec.display === "strip"
      ? "strip"
      : rec.display === "steer"
        ? "steer"
        : null;
  if (!display) return { error: "bad_display" };
  const clientId = typeof rec.clientId === "string" && rec.clientId.trim().length > 0
    ? rec.clientId.slice(0, 120)
    : undefined;
  // Пояс клиента — best-effort: кривой/отсутствующий молча игнорируем
  // (fail-open в серверное время), тело при этом валидно.
  const clientTz = parseClientTz(rec.clientTz);
  return clientTz
    ? { text, images, display, ...(clientId ? { clientId } : {}), clientTz }
    : { text, images, display, ...(clientId ? { clientId } : {}) };
}

/**
 * Вычищает credentials из текста ошибки перед укладкой в SSE-пейлоад.
 * Переиспользует `redactContextSecrets` (точечная редактура) — общий
 * `sanitizeLogMessage` покалечил бы обычный текст, а веб-UI показывает их людям.
 */
export function scrubError(err: unknown): string {
  return redactContextSecrets(errMsg(err));
}

/**
 * Маппит ошибку запроса в ответ (аудит §6.6): переполнение тела — 413,
 * битый JSON — 400, таймаут — 504, всё прочее — 500 с вычищенным текстом.
 *
 * Раньше любой провал читался как 400 «bad request», и настоящая ошибка
 * сервера (провайдер не ответил, ФС отдала сбой) выглядела как ошибка клиента.
 */
export function requestError(req: IncomingMessage, res: ServerResponse, err: unknown): void {
  if (err instanceof BodyOverloadedError) {
    // Семафор больших тел: не копим буферы, а просим клиента повторить позже.
    sendJson(res, 429, { error: "too_busy" });
    req.resume();
    return;
  }
  if (err instanceof BodyTooLargeError) {
    // 413 без немедленного `req.destroy()`: пока клиент дописывает тело, destroy
    // уходит как RST и fetch видит «socket closed» вместо статуса (флейк
    // webui-body-limits). Дренаж + destroy после закрытия ответа.
    res.writeHead(413, { "Content-Type": "application/json; charset=utf-8", Connection: "close" });
    res.end(JSON.stringify({ error: "body too large" }));
    req.resume();
    const kill = setTimeout(() => req.destroy(), 2000);
    res.once("close", () => {
      clearTimeout(kill);
      req.destroy();
    });
    return;
  }
  if (err instanceof SyntaxError) {
    sendJson(res, 400, { error: "invalid JSON" });
    return;
  }
  if (isTimeoutError(err)) {
    sendJson(res, 504, { error: "gateway timeout", detail: scrubError(err) });
    return;
  }
  sendJson(res, 500, { error: "internal error", detail: scrubError(err) });
}

/** Таймаут ли это (AbortError, ETIMEDOUT, «timeout» в имени/сообщении). */
function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { name?: string; code?: string; message?: string };
  if (e.name === "AbortError" || e.name === "TimeoutError") return true;
  if (e.code === "ETIMEDOUT" || e.code === "UND_ERR_CONNECT_TIMEOUT") return true;
  return typeof e.message === "string" && /timeout|timed out/i.test(e.message);
}

/** Best-effort открытие UI в браузере по умолчанию (MMA_WEBUI_OPEN=0 отключает). */
export function tryOpenBrowser(url: string): void {
  if (readEnv("WEBUI_OPEN") === "0") return;
  try {
    const platform = process.platform;
    const cmd =
      platform === "win32"
        ? `start "" "${url}"`
        : platform === "darwin"
          ? `open "${url}"`
          : `xdg-open "${url}"`;
    const child = exec(cmd, { windowsHide: true });
    child.unref?.();
  } catch {
    /* best-effort — открытие браузера не должно ломать старт */
  }
}
