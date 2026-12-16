/**
 * Шов E1: обёртка провайдера, редактирующая egress к модели (спека
 * `2026-10-19-corporate-data-policy-design.md`, §6.2).
 *
 * Регистрация **глобальная** (прецедент `setProviderMemoryApplier`): и активная
 * фабрика (`buildActiveProvider`), и `buildManagedProvider` (критик/эксперт)
 * собирают провайдера через `ProviderManager.build()`, поэтому обёртка в одной
 * точке покрывает оба пути (R17). Слой провайдеров НЕ импортирует security —
 * только структурный контракт guard (INV-3).
 *
 * Стрим `openai-compat` собирает аргументы тула из дельт и отдаёт одним чанком;
 * универсальный hold-back «хвоста» поэтому не нужен (проверено тестами
 * `tests/llm/split-token-stream.test.ts`).
 */
import type { ChatOptions, Chunk, LLMProvider, Message, ToolDefinition } from "../../llm/provider";
import { StreamingRedactor } from "./sanitizing-output";

/** Структурный контракт guard'а (реализация — `modules/security/data-policy`). */
export interface ProviderEgressGuard {
  readonly target: { kind: string; trusted: boolean; host?: string };
  sanitizeChat(
    messages: unknown[],
    tools?: unknown[],
  ): { messages: unknown[]; tools?: unknown[]; changed: boolean };
  /** Ре-гидратировать плейсхолдеры в аргументах тула (INV-D5). */
  rehydrateArgs(rawArgs: string): string;
  /** Response-side DLP: очистить ответ провайдера (опционально для совместимости). */
  filterOutput?(text: string): string;
}

/** Запись провайдера, по которой выносится вердикт доверия. */
export interface EgressEntryRef {
  type: string;
  baseUrl: string;
  /** Сессия сборки: журнал DLP и скоуп карты токенов (INV-D11). */
  sessionId?: string;
  /** Живой id сессии: guard переживает кеш провайдера и смену сессии. */
  getSessionId?: () => string | undefined;
}

/** Фабрика guard'а: `undefined` — политика выключена (kill-switch). */
export type EgressGuardFactory = (entry: EgressEntryRef) => ProviderEgressGuard | undefined;

let factory: EgressGuardFactory | null = null;

/** Глобально зарегистрировать фабрику guard (ставит провайдерная фаза bootstrap). */
export function setEgressGuard(next: EgressGuardFactory | null): void {
  factory = next;
}

/** Guard для записи провайдера или `undefined` (нет регистрации/политика off). */
export function getEgressGuard(entry: EgressEntryRef): ProviderEgressGuard | undefined {
  return factory?.(entry);
}

/**
 * Ре-гидратация аргументов тула. Работаем на уровне JSON-значений: токен стоит
 * внутри строки, и подстановка реального Windows-пути в сырой JSON сломала бы
 * экранирование (`C:\work` → `\w`). Не-JSON оставляем как есть.
 */
function rehydrateToolArguments(rawArgs: string, guard: ProviderEgressGuard): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawArgs);
  } catch {
    return rawArgs;
  }
  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return guard.rehydrateArgs(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = walk(v);
      return out;
    }
    return value;
  };
  return JSON.stringify(walk(parsed));
}

/**
 * Провайдер-обёртка: санитизирует исходящий вызов перед отправкой и
 * ре-гидратирует токены в аргументах тулов из стрима. Семантика стрима
 * (порядок чанков, `done`/`usage`/`warning`, abort) сохраняется 1:1.
 */
export class SanitizingProvider implements LLMProvider {
  /**
   * Пробрасываем геттер сессии: OpenCode Go/Zen требуют `x-opencode-session`.
   * Без него обёртка DLP «теряла» сессию у эксперта/критика (тест
   * `expert-provider.test.ts` после bootstrap с установленным egress guard).
   */
  getSessionId?: () => string | undefined;

  constructor(
    private readonly inner: LLMProvider,
    private readonly guard: ProviderEgressGuard,
  ) {
    this.getSessionId = (inner as LLMProvider & { getSessionId?: () => string | undefined }).getSessionId;
  }

  get model(): string {
    return this.inner.model;
  }

  get contextWindow(): number {
    return this.inner.contextWindow;
  }

  /** Лимит completion-токенов провайдера пробрасывается 1:1 (INV-C5). */
  get maxCompletionTokens(): number | undefined {
    return this.inner.maxCompletionTokens;
  }

  /**
   * Механизм reasoning пробрасывается 1:1 (INV-R2): без этого bootstrap
   * с установленным egress guard «терял» стратегию провайдера, и тесты
   * (порядковый pollутинг глобального setEgressGuard) падали на пустом поле.
   */
  get reasoningStrategy(): string | undefined {
    return this.inner.reasoningStrategy;
  }

  get reasoningLevels(): string[] | undefined {
    return this.inner.reasoningLevels;
  }

  countTokens(text: string): number {
    return this.inner.countTokens(text);
  }

  listModels(): Promise<string[]> {
    return this.inner.listModels();
  }

  async *chat(
    messages: Message[],
    tools?: ToolDefinition[],
    signal?: AbortSignal,
    options?: ChatOptions,
  ): AsyncIterable<Chunk> {
    // Fail-closed: ошибка классификатора бросает EgressBlockedError ДО отправки.
    const sanitized = this.guard.sanitizeChat(messages, tools);
    const safeMessages = sanitized.messages as Message[];
    const safeTools = (sanitized.tools ?? tools) as ToolDefinition[] | undefined;
    const redact = (text: string): string =>
      this.guard.filterOutput ? this.guard.filterOutput(text) : text;
    const textRedactor = new StreamingRedactor(redact);
    const reasoningRedactor = new StreamingRedactor(redact);
    const flushText = function* (type: "text" | "reasoning"): Generator<Chunk> {
      const rest = type === "text" ? textRedactor.flush() : reasoningRedactor.flush();
      if (rest) yield { type, content: rest };
    };
    let activeType: "text" | "reasoning" | null = null;
    for await (const chunk of this.inner.chat(safeMessages, safeTools, signal, options)) {
      if (chunk.type === "text" || chunk.type === "reasoning") {
        if (activeType && activeType !== chunk.type) yield* flushText(activeType);
        activeType = chunk.type;
        const redactor = chunk.type === "text" ? textRedactor : reasoningRedactor;
        const out = redactor.push(chunk.content ?? "");
        if (out) yield { ...chunk, content: out };
        continue;
      }
      if (chunk.type === "done") {
        if (activeType) yield* flushText(activeType);
        activeType = null;
        yield* flushText("text");
        yield* flushText("reasoning");
        yield chunk;
        continue;
      }
      if (chunk.type === "tool_call" && chunk.toolCall) {
        let args = chunk.toolCall.arguments;
        if (this.guard.filterOutput) args = this.guard.filterOutput(args);
        yield {
          ...chunk,
          toolCall: {
            ...chunk.toolCall,
            arguments: rehydrateToolArguments(args, this.guard),
          },
        };
        continue;
      }
      yield chunk;
    }
    // Провайдер без `done`: отдаём удержанный хвост, чтобы текст не потерялся.
    yield* flushText("text");
    yield* flushText("reasoning");
  }
}
