/**
 * Идентификаторы сессий. Случайная часть — `crypto.randomBytes`, а не
 * `Math.random`: при одном общем bearer-токене предсказуемые id перебираются.
 *
 * Формат: `ses_<8 time36>_<16 latin>`. Суффикс — только строчные латинские
 * буквы без цифр: длинные цифровые серии (`\d{10}`) детектор PII принимает за
 * паспорт/ИНН и заменяет в ответах API на `<PII:…>`, ломая идентификатор.
 * Старые id (`ses_<time36>_<6 base36>`) остаются валидными: id — непрозрачная
 * строка, а не разбираемый контракт.
 */
import { randomBytes } from "node:crypto";

/** Алфавит суффикса: без цифр, чтобы id не выглядел персональными данными. */
const SUFFIX_ALPHABET = "abcdefghijklmnopqrstuvwxyz";
const SUFFIX_LEN = 16;

/** Случайный суффикс (без цифровых серий, см. шапку модуля). */
function randomSuffix(): string {
  const bytes = randomBytes(SUFFIX_LEN);
  let out = "";
  for (let i = 0; i < SUFFIX_LEN; i++) out += SUFFIX_ALPHABET[bytes[i] % SUFFIX_ALPHABET.length];
  return out;
}

/**
 * Каноническая форма id сессии. `ses_` + строчные латинские/цифры/`_`.
 * Совпадает и со старым форматом (`ses_<time36>_<6 base36>`), поэтому апидейт
 * не скрывает ранее созданные сессии.
 */
export const SESSION_ID_RE = /^ses_[a-z0-9_]{1,80}$/;

/** Каноничная ли форма id (документированный контракт `newSessionId`). */
export function isValidSessionId(id: string): boolean {
  return SESSION_ID_RE.test(id);
}

/**
 * Безопасен ли id как ОДИН сегмент пути: без `/`, `\`, NUL, `.`/`..` и
 * буквы-диска. Это enforcement против traversal в хранилище; каноническую
 * форму (`SESSION_ID_RE`) не требует, потому что легаси-сессии старого формата
 * и `unknown`-id в API должны оставаться адресуемыми (404, а не отказ).
 */
export function isSafeSessionIdPath(id: string): boolean {
  if (!id || id.length > 200) return false;
  if (id === "." || id === "..") return false;
  if (/[\\/\0]/.test(id)) return false;
  if (/^[A-Za-z]:/.test(id)) return false;
  return true;
}

/** Недопустимый id: попытка выйти за каталог хранилища. */
export class InvalidSessionIdError extends Error {
  constructor(id: string) {
    super(`invalid session id: ${id}`);
    this.name = "InvalidSessionIdError";
  }
}

/** Новый непредсказуемый id сессии. */
export function newSessionId(now = Date.now()): string {
  return `ses_${now.toString(36).padStart(8, "0")}_${randomSuffix()}`;
}

/**
 * Стабильный бизнес-ID потока (durable state, P0): `thr_` + 16 hex.
 * Хarness-generated, не сырой текст; переживает resume (round-trip в meta).
 * < 255 символов (равно 20). Hex-суффикс безопасен для логов/трейсов.
 */
export function newThreadId(): string {
  return `thr_${randomBytes(8).toString("hex")}`;
}
