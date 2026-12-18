/** Подсчёт токенов: точный (tiktoken) и дешёвая эвристика для блоков. */
import { createRequire } from "node:module";
import { getMessageText } from "./provider";
import type { ContentPart } from "./provider";

type TiktokenInstance = import("js-tiktoken/lite").Tiktoken;
type TiktokenCtor = typeof import("js-tiktoken/lite").Tiktoken;

/**
 * Общие энкодеры на процесс: декодирование рангов и построение lookup-таблиц
 * занимает сотни миллисекунд, поэтому один `Tiktoken` переиспользуется всеми
 * `TokenCounter` и создаётся только при первом реальном подсчёте/кодировании.
 */
const encoderCache = new Map<TokenEncoding, TiktokenInstance>();

function loadEncoder(encoding: TokenEncoding): TiktokenInstance {
  const cached = encoderCache.get(encoding);
  if (cached) return cached;
  // createRequire внутри функции: статические import рангов/библиотеки
  // загружали бы ~1.1 МБ cl100k на каждом старте, включая `--version`.
  const req = createRequire(import.meta.url);
  const { Tiktoken } = req("js-tiktoken/lite") as { Tiktoken: TiktokenCtor };
  const ranksModule = req(
    encoding === "o200k" ? "js-tiktoken/ranks/o200k_base" : "js-tiktoken/ranks/cl100k_base",
  ) as { default?: unknown };
  const ranks = (ranksModule.default ?? ranksModule) as ConstructorParameters<TiktokenCtor>[0];
  const encoder = new Tiktoken(ranks);
  encoderCache.set(encoding, encoder);
  return encoder;
}

/**
 * Класс BPE-энкодинга модели (L6). `o200k` — OpenAI 4o/o1/o3/o4/4.1/5;
 * всё остальное (локальные, Anthropic — для него точного ранга в tiktoken
 * нет, cl100k здесь осознанное приближение) — `cl100k`.
 */
export type TokenEncoding = "cl100k" | "o200k";

const O200K_RE = /(gpt-4o|gpt-4\.1|gpt-5|chatgpt-4o|\bo[134](-mini|-preview)?\b)/i;

/** Энкодинг по имени модели; пустое/неизвестное — cl100k (статус-кво локали). */
export function encodingForModel(model: string | undefined): TokenEncoding {
  if (!model) return "cl100k";
  return O200K_RE.test(model) ? "o200k" : "cl100k";
}

/**
 * Скриптозависимая ОЦЕНКА токенов (дешёвая, без полной токенизации). Достаточно
 * дешёвая для каждого PromptBlock; на этапе сборки точного TokenCounter может
 * не быть в scope. Замерено на cl100k_base: латиница ~4 символа/токен, кириллица
 * ~2.5 символа/токен (плотнее латиницы), CJK/хангыль — выбросы ~1–1.5 токена/
 * символ. Держим оценку в пределах ±30% от точного cl100k-счётчика.
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let cyr = 0;
  let rest = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (
      (code >= 0x3000 && code <= 0x9fff) || // CJK unified + symbols
      (code >= 0xac00 && code <= 0xd7af) || // Hangul syllables
      (code >= 0xff00 && code <= 0xffef) // fullwidth forms
    ) {
      cjk++;
    } else if (code >= 0x0400 && code <= 0x052f) {
      cyr++;
    } else {
      rest++;
    }
  }
  return Math.ceil(cjk / 1.5 + cyr / 2.5 + rest / 4);
}

/**
 * Точный счётчик токенов (L6): энкодинг выбирается по имени модели, а не
 * захардкожен. Оба ранга (`cl100k_base` ~1.1 МБ, `o200k_base` ~2.3 МБ) и
 * построение `Tiktoken` ленивы: конструктор только запоминает encoding, а
 * общий энкодер на процесс создаётся при первом `count`/`encode`/`decode`.
 * Дефолт без модели — cl100k (статус-кво).
 */
export class TokenCounter {
  /** Выбранный энкодинг (для диагностики, какой линейкой считали). */
  readonly encoding: TokenEncoding;

  constructor(model?: string) {
    this.encoding = encodingForModel(model);
  }

  private ensureEncoder(): TiktokenInstance {
    return loadEncoder(this.encoding);
  }

  /**
   * Считает токены текста.
   * @param text текст; @returns число токенов.
   */
  count(text: string): number {
    if (!text) return 0;
    return this.ensureEncoder().encode(text).length;
  }

  /**
   * Считает токены сообщений с оверхедом ролей/границ (~4/сообщение).
   * @param messages сообщения чата; @returns суммарные токены.
   */
  countMessages(messages: Array<{ role: string; content: string | ContentPart[] }>): number {
    let total = 0;
    for (const msg of messages) {
      // ~4 токена оверхеда на сообщение (роль, границы)
      total += 4;
      const text = getMessageText(msg.content);
      total += this.count(text);
      if (msg.role === "tool") total += 2; // tool_call_id
    }
    total += 2; // прайминг ассистента
    return total;
  }

  /**
   * Кодирует текст в токены.
   * @param text текст; @returns массив id токенов.
   */
  encode(text: string): number[] {
    return this.ensureEncoder().encode(text);
  }

  /**
   * Декодирует токены в текст.
   * @param tokens id токенов; @returns текст.
   */
  decode(tokens: number[]): string {
    return this.ensureEncoder().decode(tokens);
  }
}
