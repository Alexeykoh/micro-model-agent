/**
 * Обратимая псевдонимизация: карта «значение ↔ токен» на сессию. Токены
 * **неперебираемы** (крипто-случайный hex, INV-D9); ре-гидратация — только по
 * точному попаданию. Карта делится форками (INV-D11) — это её владелец, один писатель.
 * Кеш проекции (`project.ts`) привязан к карте: повторный текст не пересчитывается,
 * смена политики — новое значение ключа.
 */
import { randomBytes } from "node:crypto";
import type { DataClass } from "./types";

/** Метка класса в токене. */
const LABEL: Record<string, string> = {
  path: "PATH",
  machine: "HOST",
  env: "ENV",
  secret: "SECRET",
  pii: "PII",
  "file-content": "FILE",
};

/** Регулярка токенов: `<LABEL:hex>`. Регистр hex не важен (INV-S3). */
const TOKEN_RE = /<([A-Za-z]+):([0-9a-f]{8,})>/gi;

/** Карта токенов (значение → токен и обратно). */
export class TokenMap {
  private valueToToken = new Map<string, string>();
  private tokenToValue = new Map<string, string>();
  /** Индекс в нижнем регистре: модель может написать hex в верхнем регистре (INV-S3). */
  private tokenToValueLower = new Map<string, string>();

  /** Токен для значения (создаёт при первом обращении, идемпотентно). */
  tokenFor(value: string, dataClass: DataClass): string {
    const existing = this.valueToToken.get(value);
    if (existing) return existing;
    const label = LABEL[dataClass] ?? "DP";
    const token = `<${label}:${randomBytes(6).toString("hex")}>`;
    this.valueToToken.set(value, token);
    this.tokenToValue.set(token, value);
    this.tokenToValueLower.set(token.toLowerCase(), value);
    return token;
  }

  /** Значение по токену, если он наш (иначе undefined — чужой токен не трогаем). */
  valueFor(token: string): string | undefined {
    const exact = this.tokenToValue.get(token);
    if (exact !== undefined) return exact;
    return this.tokenToValueLower.get(token.toLowerCase());
  }

  has(token: string): boolean {
    return this.valueFor(token) !== undefined;
  }

  get size(): number {
    return this.tokenToValue.size;
  }

  /** Снимок для диагностики (без оригинала: только количество и метки). */
  labels(): string[] {
    return [...this.tokenToValue.keys()].map((t) => t.replace(/:[0-9a-f]+\>$/, ">"));
  }
}

/**
 * Ре-гидратировать токены в тексте (аргументы тула, INV-D5). Неизвестный токен
 * остаётся как есть, но сообщается через `onUnknown` (INV-15: fail-open не
 * молчит — модель могла исказить hex, и это должно быть видно в логе).
 * `map === undefined` → текст без изменений.
 */
export interface RehydrateOptions {
  /** Токен не найден в карте (чужой/искажённый) — вызвать один раз на токен. */
  onUnknown?: (token: string) => void;
}

export function rehydrate(
  text: string,
  map: TokenMap | undefined,
  opts?: RehydrateOptions,
): string {
  if (!map || text.indexOf("<") === -1) return text;
  return text.replace(TOKEN_RE, (whole) => {
    const value = map.valueFor(whole);
    if (value === undefined) {
      opts?.onUnknown?.(whole);
      return whole;
    }
    return value;
  });
}

/** Заменить в тексте все токены на их значения (алиас `rehydrate`). */
export function rehydrateArgs(
  text: string,
  map: TokenMap | undefined,
  opts?: RehydrateOptions,
): string {
  return rehydrate(text, map, opts);
}
