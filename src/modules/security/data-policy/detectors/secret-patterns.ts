/**
 * Паттерны детектора секретов для DLP-egress (значения, не идентификаторы).
 *
 * Отдельный набор, а не `TARGETED_SECRET_PATTERNS` из `data-sanitizer`: тот
 * сделан для логов (ломать строку нельзя, лишняя редакция не страшна), а здесь
 * нужен диапазон **значения** и точность (INV-S1/S2).
 *
 * Сюда же — AD-секреты (NTLM/LM-хэши, userPassword) и популярные форматы
 * облачных токенов/вебхуков/приватных ключей; ложное срабатывание проверяется
 * формой значения (`looksSecret`) и `validate`.
 */

/** Символы, допустимые в «сыром» значении: буквы, цифры и разделители. */
const VALUE_CHARS = "A-Za-z0-9_\\-.\\/+~";

/**
 * Префикс идентификатора (`MA_CANARY_TOKEN`, `SERVICE_API_KEY`): сегменты из
 * букв/цифр с разделителем `_` или `-`. Без него `\bTOKEN` не матчится, потому
 * что перед TOKEN стоит подчёркивание — символ слова.
 */
const KEY_PREFIX = "(?:[A-Za-z0-9]+[_-])*";

/** Идентификаторы ключа, за которыми может стоять секрет. */
const KEY_ID =
  "(?:api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|" +
  "secret[_-]?key|private[_-]?key|client[_-]?secret|clientsecret|secret|" +
  "password|passwd|pwd|passphrase|passcode|" +
  "secret[_-]?access[_-]?key|aws[_-]?secret[_-]?access[_-]?key|" +
  "account[_-]?key|shared[_-]?access[_-]?key|sas[_-]?token|connection[_-]?string|" +
  "database[_-]?url|db[_-]?url|user[_-]?password|unicodepwd|ms[_-]?mcs[_-]?adm[_-]?pwd|" +
  "bind[_-]?password|bind[_-]?pwd|auth[_-]?key|encryption[_-]?key|signing[_-]?key|" +
  "ntlm[_-]?hash|lm[_-]?hash|password[_-]?hash|session[_-]?token|api[_-]?secret)";

/** Известные префиксы секретов: форма однозначна, значение маскируется целиком. */
export const KNOWN_PREFIX =
  /^(?:oc_sk_|sk-|(?:sk|rk)_(?:live|test)_|gh[pousr]_|github_pat_|glpat-|npm_|pypi-|hf_|AIza|SG\.|dop_v1_|doo_v1_|hvs\.|lin_api_|shp(?:at|ca|ss)_|sq0(?:atp|csp)-|xapp-|xox[baprs]-|(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)|ctx7sk-|whsec_|xai-|gsk_|pplx-|dapi[0-9a-f]{32}|ya29\.|AGE-SECRET-KEY-1)/;

/** Один паттерн детектора: диапазон значения и признак «значение в кавычках». */
export interface SecretPattern {
  re: RegExp;
  /** Индекс группы со значением (0 — весь матч). */
  valueGroup: number;
  /** Значение взято в кавычки: короткие литералы тоже считаем секретом. */
  quoted: boolean;
  /** Вид находки (в журнал уходит вид класса, не id паттерна). */
  kind: string;
  /** Доп. фильтр значения (для форматов, где структура уже сигнал). */
  validate?: (value: string) => boolean;
}

/** Значение — уже готовая маска/плейсхолдер: повторно не секрет. */
function isMaskLike(value: string): boolean {
  const v = value.trim();
  return /^\$\{/.test(v) || v.startsWith("$") || /^\[[A-Z][A-Z-]*\]$/.test(v) || /^<[A-Z]+:/.test(v);
}

const CODE_WORDS = new Set([
  "password",
  "passwd",
  "secret",
  "token",
  "string",
  "number",
  "boolean",
  "object",
  "symbol",
  "undefined",
  "null",
  "true",
  "false",
  "value",
  "function",
]);

const PROPERTY_ACCESS_RE = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+$/;

/**
 * Литерал секрета без кавычек после явного имени (`password=hunter2`,
 * `LAPS password: hunter2`, `userPassword=mysecret`).
 *
 * Отличие от `looksSecret`: короткие значения 6–15 символов допустимы, если
 * в них есть цифра/спецсимвол либо это однорегистровое слово от 8 символов.
 * Ссылки на код (`confirmPassword`, `jwt.sign`, `process.env.X`) отсекаются.
 */
export function looksStrongSecretLiteral(value: string): boolean {
  const v = value.trim();
  if (!v || isMaskLike(v)) return false;
  if (KNOWN_PREFIX.test(v)) return true;
  if (CODE_WORDS.has(v.toLowerCase())) return false;
  if (PROPERTY_ACCESS_RE.test(v)) return false;
  if (/^(?:process|import|require|function|new|await|this|self|window|config|env)\./.test(v)) {
    return false;
  }
  if (/=>|===|!==|&&|\|\||\$\{/.test(v)) return false;
  const hasDigit = /\d/.test(v);
  const hasLetter = /[A-Za-z]/.test(v);
  const hasSpecial = /[^A-Za-z0-9]/.test(v);
  if (!hasLetter) return false;
  if (hasDigit || hasSpecial) {
    if (v.length < 5) return false;
    // `getSecret`, `confirmPassword` — смешанный регистр без цифр/спецсимволов.
    if (!hasDigit && !hasSpecial && /[a-z]/.test(v) && /[A-Z]/.test(v)) return false;
    return true;
  }
  // Парольная фраза из букв: нижний/верхний регистр или смешанный с заглавной
  // (`MySecretPassword`), от 8 знаков. `confirmPassword`/`getPassword` — строчные.
  return v.length >= 8 && (v === v.toLowerCase() || v === v.toUpperCase() || /^[A-Z]/.test(v));
}

/**
 * Паттерны детектора. Порядок важен: более специфичные идут первыми, иначе
 * `key = value` перехватит `Bearer …`.
 */
export const PATTERNS: SecretPattern[] = [
  // JSON: `"api_key": "…"` — ключ тоже в кавычках (иначе `key=value` не видит).
  {
    re: new RegExp(`(["'])${KEY_PREFIX}${KEY_ID}\\1\\s*:\\s*(["'])([^"'\\n]{6,200})\\2`, "gi"),
    valueGroup: 3,
    quoted: true,
    kind: "secret:key",
  },
  // `api_key = "…"` — значение в кавычках.
  {
    re: new RegExp(`\\b${KEY_PREFIX}${KEY_ID}\\s*[:=]\\s*(["'])([${VALUE_CHARS}]{6,})\\1`, "gi"),
    valueGroup: 2,
    quoted: true,
    kind: "secret:key",
  },
  // Явные имена паролей/секретов без кавычек, в том числе короткие значения
  // (`password=hunter2`, `LAPS password: hunter2`, `userPassword=…`).
  // Идёт до общего правила: форма значения проверяется строже по контексту.
  {
    re: new RegExp(
      `\\b${KEY_PREFIX}(?:password|passwd|pwd|passphrase|passcode|secret|secret[_-]?key|` +
        "token|bearer|api[_-]?key|apikey|" +
        "user[_-]?password|unicodepwd|ms[_-]?mcs[_-]?adm[_-]?pwd|adm[_-]?pwd|" +
        "client[_-]?secret|secret[_-]?access[_-]?key|api[_-]?secret|auth[_-]?key|" +
        "encryption[_-]?key|signing[_-]?key|private[_-]?key|account[_-]?key|" +
        "shared[_-]?access[_-]?key|bind[_-]?password)\\s*[:=]\\s*" +
        "([A-Za-z0-9_\\-./+~@!#$%^&*?]{5,})",
      "gi",
    ),
    valueGroup: 1,
    quoted: false,
    kind: "secret:key",
    validate: looksStrongSecretLiteral,
  },
  // `api_key = …` — значение без кавычек.
  {
    re: new RegExp(`\\b${KEY_PREFIX}${KEY_ID}\\s*[:=]\\s*([${VALUE_CHARS}]{8,})`, "gi"),
    valueGroup: 1,
    quoted: false,
    kind: "secret:key",
  },
  // `Authorization: Basic <base64>` — маскируется только значение.
  {
    re: /\bAuthorization\s*:\s*Basic\s+([A-Za-z0-9+/=]{8,})/gi,
    valueGroup: 1,
    quoted: false,
    kind: "secret:basic",
  },
  // `Authorization: Bearer <token>` — маскируется только токен.
  {
    re: /\bBearer\s+([A-Za-z0-9_\-.=+/]{12,})/gi,
    valueGroup: 1,
    quoted: false,
    kind: "secret:bearer",
    validate: (v) => v.length >= 12 && (/[0-9._\-+/=]/.test(v) || v.length >= 20),
  },
  // JWT.
  {
    re: /\beyJ[A-Za-z0-9_\-]{8,}\.[A-Za-z0-9_\-]{4,}\.[A-Za-z0-9_\-]{4,}/g,
    valueGroup: 0,
    quoted: false,
    kind: "secret:jwt",
  },
  // Приватный ключ целиком (PEM/OpenSSH/PGP) и отдельный заголовок, если блок
  // обрезан. Отдельный заголовок ловит и `BEGIN RSA PRIVATE KEY` без END.
  {
    re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----[\s\S]{0,524288}?-----END (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/g,
    valueGroup: 0,
    quoted: true,
    kind: "secret:private-key",
  },
  {
    re: /-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY(?: BLOCK)?-----/g,
    valueGroup: 0,
    quoted: true,
    kind: "secret:private-key",
  },
  // Учётные данные в URI подключения: `postgres://user:pass@host/db` и
  // `redis://:pass@host` (пустой логин).
  {
    re: /\b[a-z][a-z0-9+.-]{1,20}:\/\/([^\s:/@]{0,64}):([^\s/@]{1,128})@/gi,
    valueGroup: 2,
    quoted: false,
    kind: "secret:connection",
    validate: (v) => v.length >= 3 && !isMaskLike(v),
  },
  // Вебхуки Slack / Discord / Teams — сам URL является секретом.
  {
    re: /\bhttps:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]{20,}/g,
    valueGroup: 0,
    quoted: true,
    kind: "secret:webhook",
  },
  {
    re: /\bhttps:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/webhooks\/\d{5,}\/[A-Za-z0-9_-]{20,}/g,
    valueGroup: 0,
    quoted: true,
    kind: "secret:webhook",
  },
  {
    re: /\bhttps:\/\/[A-Za-z0-9.-]+\.webhook\.office\.com\/[A-Za-z0-9@/_-]{20,}/g,
    valueGroup: 0,
    quoted: true,
    kind: "secret:webhook",
  },
  // Подписанные URL: Azure SAS `?sig=`, AWS `X-Amz-Signature=`, GCS.
  // Значение с percent-encoding — режем только по разделителям.
  {
    re: /[?&](?:sig|signature|x-amz-signature|x-goog-signature)=([^&\s#"']{16,})/gi,
    valueGroup: 1,
    quoted: false,
    kind: "secret:key",
    validate: (v) => !isMaskLike(v),
  },
  // Telegram Bot API token: `<bot-id>:AA…`.
  {
    re: /\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b/g,
    valueGroup: 0,
    quoted: false,
    kind: "secret:prefix",
  },
  // Формат secretsdump: `user:RID:LM:NT:::`. Маскируем пару хэшей, логин и RID
  // остаются — по ним видно, чья учётка.
  {
    re: /(?<=:)([0-9a-fA-F]{32}:[0-9a-fA-F]{32})(?=:::)/g,
    valueGroup: 1,
    quoted: false,
    kind: "secret:ntlm",
  },
  // Именованный NTLM/LM-хэш: `NTLM hash: <32 hex>`.
  {
    re: /\b(?:NTLM|LM|NT)[- ]?(?:hash|password)?\s*[:=]\s*([0-9a-fA-F]{32})\b/gi,
    valueGroup: 1,
    quoted: false,
    kind: "secret:ntlm",
  },
  // Пароль приложений Apple/iCloud: 4×4 строчные буквы без цифр (сигнал — форма).
  {
    re: /(?<![A-Za-z0-9_-])[a-z]{4}(?:-[a-z]{4}){3}(?![A-Za-z0-9_-])/g,
    valueGroup: 0,
    quoted: false,
    kind: "secret:app-password",
  },
  // Известные префиксы (однозначная форма).
  {
    re: /\b(?:oc_sk_[A-Za-z0-9_-]{16,}|sk-(?:proj-|ant-)?[A-Za-z0-9_-]{16,}|(?:sk|rk)_(?:live|test)_[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{20,}|npm_[A-Za-z0-9]{30,}|pypi-[A-Za-z0-9_-]{20,}|hf_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{35}|SG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}|dop_v1_[a-f0-9]{64}|doo_v1_[a-f0-9]{64}|hvs\.[A-Za-z0-9_-]{20,}|lin_api_[A-Za-z0-9]{20,}|shp(?:at|ca|ss)_[A-Fa-f0-9]{32}|sq0(?:atp|csp)-[A-Za-z0-9_-]{20,}|xapp-[A-Za-z0-9-]{10,}|xox[baprs]-[A-Za-z0-9-]{10,}|(?:AKIA|ASIA|AGPA|AIDA|AROA|AIPA|ANPA|ANVA)[A-Z0-9]{16}|ctx7sk-[A-Za-z0-9_-]{10,}|whsec_[A-Za-z0-9+/=_-]{20,}|xai-[A-Za-z0-9_-]{20,}|gsk_[A-Za-z0-9_-]{20,}|pplx-[A-Za-z0-9_-]{20,}|dapi[0-9a-f]{32}|ya29\.[A-Za-z0-9_-]{20,}|AGE-SECRET-KEY-1[A-Z0-9]{20,})/g,
    valueGroup: 0,
    quoted: false,
    kind: "secret:prefix",
  },
];

/**
 * Похоже ли значение на секрет (INV-S1): известный префикс — всегда; иначе
 * кавычки (литерал ≥6 без code-слов), либо цифра+буква и длина/разделитель.
 * `confirmPassword` и `process.env.X` — не секреты; `'hunter2'` и `sk-proj-…` — да.
 */
export function looksSecret(value: string, quoted: boolean): boolean {
  if (!value) return false;
  if (KNOWN_PREFIX.test(value)) return true;
  const hasDigit = /\d/.test(value);
  const hasLetter = /[A-Za-z]/.test(value);
  if (quoted) {
    if (value.length < 6 || (!hasLetter && !hasDigit)) return false;
    if (CODE_WORDS.has(value.toLowerCase())) return false;
    if (PROPERTY_ACCESS_RE.test(value)) return false;
    if (/^(?:process|import|require|function|new|await|this|self|window|config|env)\./.test(value)) {
      return false;
    }
    if (/=>|===|!==|&&|\|\||\$\{/.test(value)) return false;
    return true;
  }
  if (!hasDigit || !hasLetter) return false;
  if (value.length >= 16) return true;
  return value.length >= 8 && /[._\-+/~]/.test(value);
}

/**
 * Маскированный отпечаток секрета для UI (`sk-p…a2`): первые 4 и последние 2
 * символа. Значение целиком не восстанавливается (INV-DLP-6), а сама строка
 * не матчится детектором повторно (INV-DLP-7).
 */
export function secretPreview(value: string): string | undefined {
  if (value.length < 8) return undefined;
  return `${value.slice(0, 4)}…${value.slice(-2)}`;
}
