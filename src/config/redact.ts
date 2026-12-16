// Маскирование секретов для показа конфига (`mma config show`).
/** Ключи, чьи строковые значения — секреты и маскируются при показе. */
const SECRET_KEYS = new Set([
  "apiKey",
  "api_key",
  "apikey",
  "token",
  "tokens",
  "secret",
  "password",
  "authorization",
  "webhookUrl",
  "webhookSecret",
  "clientSecret",
  "client_secret",
  "accessToken",
  "refreshToken",
  "privateKey",
  "refresh_token",
]);

/** Объектные ключи, где чувствительно КАЖДОЕ значение (карты headers/env). */
const SECRET_MAPS = new Set(["headers", "env"]);

/**
 * Карты «класс → значение», где имена ключей (`secret`, `pii`, …) — это
 * идентификаторы классов, а не имена секретных полей: значения не маскируем.
 */
const LITERAL_VALUE_MAPS = new Set(["classActions", "confidenceOverrides"]);

const MASK = "***";

function walk(value: unknown, parentKey?: string, depth = 0, regexToSource = false): unknown {
  if (depth > 100) return value;
  if (typeof value === "string") {
    // Пустой секрет — это «не задан», а не скрытое значение: UI должен
    // показать пустое поле, иначе "***" сохранится как сам ключ.
    if (parentKey && SECRET_KEYS.has(parentKey) && value.length > 0) return MASK;
    return value;
  }
  if (value instanceof RegExp) return regexToSource ? value.source : value;
  if (Array.isArray(value)) {
    return value.map((v) => walk(v, parentKey, depth + 1, regexToSource));
  }
  if (value && typeof value === "object") {
    if (parentKey && SECRET_MAPS.has(parentKey)) {
      const masked: Record<string, unknown> = {};
      for (const k of Object.keys(value as Record<string, unknown>)) masked[k] = MASK;
      return masked;
    }
    const out: Record<string, unknown> = {};
    const literalKeys = parentKey !== undefined && LITERAL_VALUE_MAPS.has(parentKey);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = walk(v, literalKeys ? undefined : k, depth + 1, regexToSource);
    }
    return out;
  }
  return value;
}

/** Возвращает глубокую копию `config` с секретами, заменёнными на `***`. */
export function redactConfigSecrets<T>(config: T): T {
  return walk(config) as T;
}

/**
 * Копия конфига для JSON-транспорта (`GET /api/config`): секреты замаскированы,
 * `RegExp` превращён в `.source` — иначе `JSON.stringify` отдаёт `{}` и UI
 * рисует `[object Object]` вместо паттерна.
 */
export function serializeConfigForWire<T>(config: T): T {
  return walk(config, undefined, 0, true) as T;
}
