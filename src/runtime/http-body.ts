// Чтение и разбор HTTP-тела: общий runtime-слой для `mma web` и `mma serve`.
/**
 * Капом владеет вызывающий: webui дополнительно ограничивает тело по маршруту
 * (`bodyCapFor`), сервис передаёт свой `MAX_JSON_BYTES`. Здесь только механика
 * буферизации и разбора, без знания о маршрутах.
 */
import type { IncomingMessage } from "node:http";
import { StringDecoder } from "node:string_decoder";

/**
 * Жёсткий максимум тела сообщения. Раньше был 768 МБ (10 картинок по 50 МБ
 * после base64) — tokenless loopback мог положить процесс OOM. 128 МБ хватает
 * для обычных вложений; экстремальные наборы упираются в `413`.
 */
export const MAX_BODY_BYTES = 128 * 1024 * 1024;

/** Дефолтный кап для обычных JSON-запросов (1 МБ). */
export const DEFAULT_MAX_BODY_BYTES = 1024 * 1024;

/**
 * Одновременных больших чтений: больше двух буферов по 128 МБ — уже риск OOM.
 * Считаются только чтения с капом выше дефолтного (маршрут сообщений).
 */
export const MAX_CONCURRENT_BODY_READS = 2;

/** Бросается из readBody при превышении капа (маппится в HTTP 413). */
export class BodyTooLargeError extends Error {
  constructor() {
    super("body too large");
    this.name = "BodyTooLargeError";
  }
}

/** Бросается, когда все слоты больших чтений заняты (маппится в HTTP 429). */
export class BodyOverloadedError extends Error {
  constructor() {
    super("too many concurrent body reads");
    this.name = "BodyOverloadedError";
  }
}

let activeBodyReads = 0;

/** Пытается занять слот большого чтения; false — перегрузка. */
export function tryAcquireBodySlot(): boolean {
  if (activeBodyReads >= MAX_CONCURRENT_BODY_READS) return false;
  activeBodyReads++;
  return true;
}

/** Освобождает слот большого чтения (идемпотентно снизу). */
export function releaseBodySlot(): void {
  if (activeBodyReads > 0) activeBodyReads--;
}

/** Текущее число больших чтений (для тестов/диагностики). */
export function inFlightBodyReads(): number {
  return activeBodyReads;
}

/** Сброс счётчика между тестами. */
export function resetBodyReadsForTests(): void {
  activeBodyReads = 0;
}

/**
 * Буферизует тело запроса до `cap`. На переполнении реджектит `BodyTooLargeError`
 * БЕЗ убийства сокета: вызывающий владеет ответом 413 и рвёт запрос только
 * после флаша ответа — иначе клиент получит socket error вместо 413.
 *
 * Большие тела (кап маршрута выше дефолтного) проходят через семафор:
 * параллельные загрузки сверх `MAX_CONCURRENT_BODY_READS` получают
 * `BodyOverloadedError` (429), а не копятся в памяти.
 *
 * Декодирование инкрементальное (`StringDecoder`): нет второй копии
 * `Buffer.concat(...).toString("utf8")`.
 */
export function readBody(req: IncomingMessage, cap = MAX_BODY_BYTES): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    let slot = false;
    // Предпроверка Content-Length: не буферизовать тело, которое заведомо
    // больше капа (аудит §6.4).
    const declared = Number(req.headers?.["content-length"] ?? "0");
    if (Number.isFinite(declared) && declared > cap) {
      reject(new BodyTooLargeError());
      return;
    }
    const big = cap > DEFAULT_MAX_BODY_BYTES || (Number.isFinite(declared) && declared > DEFAULT_MAX_BODY_BYTES);
    if (big) {
      if (!tryAcquireBodySlot()) {
        reject(new BodyOverloadedError());
        return;
      }
      slot = true;
    }
    const release = (): void => {
      if (slot) {
        slot = false;
        releaseBodySlot();
      }
    };
    const decoder = new StringDecoder("utf8");
    const chunks: string[] = [];
    req.on("data", (chunk: Buffer) => {
      if (settled) return;
      size += chunk.length;
      if (size > cap) {
        settled = true;
        release();
        reject(new BodyTooLargeError());
        return;
      }
      chunks.push(decoder.write(chunk));
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      release();
      chunks.push(decoder.end());
      resolve(chunks.join(""));
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        release();
        reject(err);
      }
    });
  });
}

/** Разбор тела; `null` — битый JSON. Не-объект приводится к `{}`. */
export function parseJsonBody(raw: string): Record<string, unknown> | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
}

/**
 * Читает тело запроса (до `cap`) и разбирает его как JSON.
 * `null` — не JSON; исключение чтения пробрасывается (413/400 решает вызывающий).
 */
export function readJsonBody(
  req: IncomingMessage,
  cap: number,
): Promise<Record<string, unknown> | null> {
  return readBody(req, cap).then((raw) => parseJsonBody(raw));
}
