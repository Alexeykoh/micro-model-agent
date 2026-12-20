// Шифрование секретов конфига: AES-256-CBC + HMAC, ключ в ~/.mma/.encryption-key.
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { join } from "path";
import { readFileSync, writeFileSync, existsSync, copyFileSync } from "fs";
import { globalMmaDir } from "../../config/paths";
import { errMsg } from "../../utils";
import { hkdfSha256Sync } from "../../utils/hkdf";

/** Конфиг шифрования. */
export interface EncryptionConfig {
  /** Путь к файлу ключа. Дефолт: ~/.mma/.encryption-key */
  keyPath?: string;
  /** Алгоритм. Дефолт: aes-256-gcm */
  algorithm?: string;
}

/**
 * Дефолты конфига шифрования. `keyPath` считается ЛЕНИВО: на импорте модуля
 * нельзя трогать файловую систему (путь может уехать при смене HOME, а импорт
 * происходит до конфигурации окружения) — аудит §7.4.
 */

/** Путь к файлу ключа по умолчанию (вычисляется при первом обращении). */
function defaultKeyPath(): string {
  return join(globalMmaDir(), ".encryption-key");
}

const IV_LENGTH = 16;
const SALT_LENGTH = 16;
const KEY_LENGTH = 32;

/** Сгенерировать новый ключ шифрования. */
export function generateEncryptionKey(): Buffer {
  return randomBytes(KEY_LENGTH);
}

/** Взять ключ из файла или создать новый. */
export function getOrCreateEncryptionKey(config?: EncryptionConfig): Buffer {
  const keyPath = config?.keyPath ?? defaultKeyPath();

  // Каталог обязан существовать
  const dir = join(keyPath, "..");
  if (!existsSync(dir)) {
    // mkdirSync тут нельзя — чистая функция, создаёт вызывающий
  }

  if (!existsSync(keyPath)) {
    const key = generateEncryptionKey();
    try {
      writeFileSync(keyPath, key.toString("base64"), { mode: 0o600 });
      return key;
    } catch (e) {
      // Без персиста ключа зашифрованное станет невосстановимым при
      // следующем запуске — падаем громко, а не деградируем молча.
      throw new Error(
        `Cannot write encryption key to ${keyPath}: ${errMsg(e)}`,
      );
    }
  }

  try {
    const keyBase64 = readFileSync(keyPath, "utf8");
    return Buffer.from(keyBase64, "base64");
  } catch {
    // Битый ключ бэкапим перед выбросом
    try {
      const backupPath = `${keyPath}.corrupted.${Date.now()}`;
      copyFileSync(keyPath, backupPath);
    } catch {
      /* бэкап не удался, идём дальше */
    }
    throw new Error(
      `Encryption key file is corrupted or unreadable: ${keyPath}. ` +
        `All previously encrypted data will be unrecoverable. ` +
        `Delete the key file to generate a new one.`,
    );
  }
}

const V2_PREFIX = "v2:";

function v2Keys(key: Buffer, salt: Buffer): { encKey: Buffer; hmacKey: Buffer } {
  const material = hkdfSha256Sync(
    key,
    salt,
    Buffer.from("mma-config-encryption-v2"),
    KEY_LENGTH * 2,
  );
  return { encKey: material.subarray(0, KEY_LENGTH), hmacKey: material.subarray(KEY_LENGTH) };
}

function computeTag(iv: Buffer, encrypted: string, hmacKey: Buffer): Buffer {
  const hmac = createHmac("sha256", hmacKey);
  hmac.update(iv);
  hmac.update(Buffer.from(encrypted, "base64"));
  return hmac.digest();
}

function decryptParts(parts: string[], encKey: Buffer, hmacKey: Buffer): string {
  const iv = Buffer.from(parts[1], "base64");
  const authTag = Buffer.from(parts[2], "base64");
  const encrypted = parts[3];
  const computedTag = computeTag(iv, encrypted, hmacKey);
  if (computedTag.length !== authTag.length || !timingSafeEqual(computedTag, authTag)) {
    throw new Error("Authentication failed: invalid tag");
  }
  const decipher = createDecipheriv("aes-256-cbc", encKey, iv);
  let decrypted = decipher.update(encrypted, "base64", "utf8");
  decrypted += decipher.final("utf8");
  return decrypted;
}

function legacyKeys(key: Buffer, salt: Buffer): { encKey: Buffer; hmacKey: Buffer } {
  const encKey = scryptSync(key, salt, KEY_LENGTH);
  const hmacSalt = Buffer.concat([salt, Buffer.from([1, 2, 3, 4])]);
  const hmacKey = scryptSync(key, hmacSalt, KEY_LENGTH);
  return { encKey, hmacKey };
}

/**
 * Шифрует строку (AES-256-CBC + HMAC) в формате v2:
 * `v2:salt:iv:authTag:encrypted`. Ключ файла — 32 случайных байта, поэтому
 * HKDF-SHA256 даёт независимые enc/hmac-ключи без дорогого scryptSync.
 */
export function encryptString(plaintext: string, key: Buffer): string {
  const iv = randomBytes(IV_LENGTH);
  const salt = randomBytes(SALT_LENGTH);
  const { encKey, hmacKey } = v2Keys(key, salt);
  const cipher = createCipheriv("aes-256-cbc", encKey, iv);
  let encrypted = cipher.update(plaintext, "utf8", "base64");
  encrypted += cipher.final("base64");
  const authTag = computeTag(iv, encrypted, hmacKey);
  return `${V2_PREFIX}${salt.toString("base64")}:${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted}`;
}

/** Расшифровывает v2; legacy `salt:iv:authTag:encrypted` (scrypt) читается для миграции. */
export function decryptString(encryptedText: string, key: Buffer): string {
  if (encryptedText.startsWith(V2_PREFIX)) {
    const parts = encryptedText.slice(V2_PREFIX.length).split(":");
    if (parts.length !== 4) throw new Error("Invalid encrypted format");
    const salt = Buffer.from(parts[0], "base64");
    const { encKey, hmacKey } = v2Keys(key, salt);
    return decryptParts(parts, encKey, hmacKey);
  }
  const parts = encryptedText.split(":");
  if (parts.length !== 4) throw new Error("Invalid encrypted format");
  const salt = Buffer.from(parts[0], "base64");
  const { encKey, hmacKey } = legacyKeys(key, salt);
  return decryptParts(parts, encKey, hmacKey);
}

/** Похоже ли значение на зашифрованное (v2 `v2:salt:iv:tag:enc` или legacy). */
export function isEncryptedString(value: string): boolean {
  const isB64 = (s: string) =>
    s.length > 0 && s.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(s);
  if (value.startsWith(V2_PREFIX)) {
    const parts = value.slice(V2_PREFIX.length).split(":");
    return parts.length === 4 && parts.every(isB64);
  }
  // Формат: salt:iv:authTag:encrypted, каждая часть — base64 через двоеточие.
  const parts = value.split(":");
  return parts.length === 4 && parts.every(isB64);
}

/** Legacy-формат без префикса v2 (нужен для одноразовой миграции доменов). */
export function isLegacyEncryptedString(value: string): boolean {
  return !value.startsWith(V2_PREFIX) && isEncryptedString(value);
}

/** Имена чувствительных полей для шифрования. */
export const SENSITIVE_FIELD_NAMES = [
  "api_key",
  "apikey",
  "apiKey",
  "token",
  "access_token",
  "accessToken",
  "password",
  "passwd",
  "pwd",
  "secret",
  "private_key",
  "privateKey",
  "auth",
  "authorization",
  "key",
];

/** Имя поля указывает на чувствительные данные или нет. */
export function isSensitiveFieldName(fieldName: string): boolean {
  const lowerFieldName = fieldName.toLowerCase();
  return SENSITIVE_FIELD_NAMES.some((name) => lowerFieldName.includes(name));
}

/** Зашифровать чувствительные поля объекта (рекурсивно, RegExp не трогает). */
export function encryptSensitiveFields<T extends Record<string, unknown>>(obj: T, key: Buffer): T {
  const result: Record<string, unknown> = {};

  for (const [fieldName, value] of Object.entries(obj)) {
    if (isSensitiveFieldName(fieldName) && typeof value === "string" && !isEncryptedString(value)) {
      result[fieldName] = encryptString(value, key);
    } else if (typeof value === "object" && value !== null) {
      if (Array.isArray(value)) {
        result[fieldName] = value.map((item) =>
          typeof item === "object" && item !== null && !(item instanceof RegExp)
            ? encryptSensitiveFields(item as Record<string, unknown>, key)
            : item,
        );
      } else if (value instanceof RegExp) {
        result[fieldName] = value;
      } else {
        result[fieldName] = encryptSensitiveFields(value as Record<string, unknown>, key);
      }
    } else {
      result[fieldName] = value;
    }
  }

  return result as T;
}

/** Расшифровать чувствительные поля объекта; неудача — оставить как есть. */
export function decryptSensitiveFields<T extends Record<string, unknown>>(obj: T, key: Buffer): T {
  const result: Record<string, unknown> = {};

  for (const [fieldName, value] of Object.entries(obj)) {
    if (isSensitiveFieldName(fieldName) && typeof value === "string" && isEncryptedString(value)) {
      try {
        result[fieldName] = decryptString(value, key);
      } catch {
        // Расшифровка не удалась — оставить зашифрованное значение
        result[fieldName] = value;
      }
    } else if (typeof value === "object" && value !== null) {
      if (Array.isArray(value)) {
        result[fieldName] = value.map((item) =>
          typeof item === "object" && item !== null && !(item instanceof RegExp)
            ? decryptSensitiveFields(item as Record<string, unknown>, key)
            : item,
        );
      } else if (value instanceof RegExp) {
        result[fieldName] = value;
      } else {
        result[fieldName] = decryptSensitiveFields(value as Record<string, unknown>, key);
      }
    } else {
      result[fieldName] = value;
    }
  }

  return result as T;
}

/** Обёртка шифрования/расшифровки значений конфига. */
export class ConfigEncryptor {
  private key?: Buffer;
  private readonly config?: EncryptionConfig;

  constructor(config?: EncryptionConfig) {
    this.config = config;
  }

  private loadKey(): Buffer {
    this.key ??= getOrCreateEncryptionKey(this.config);
    return this.key;
  }

  encrypt<T extends Record<string, unknown>>(config: T): T {
    return encryptSensitiveFields(config, this.loadKey());
  }

  decrypt<T extends Record<string, unknown>>(config: T): T {
    return decryptSensitiveFields(config, this.loadKey());
  }

  getKey(): Buffer {
    return this.loadKey();
  }
}
