/** Базовые типы ядра: состояния, тулы, ответы LLM, результаты. */
import type { MetaKind, RetractInfo } from "./types-meta";
/** Состояние агентного цикла. */
export type AgentState = "INIT" | "THINK" | "ACT" | "OBSERVE" | "OUTPUT" | "ERROR";

export type { CriticReport, CriticReportCheck, CriticReportIssue } from "./types-critic";
export type { MetaKind, RetractInfo, RetractSource } from "./types-meta";

/** Колбэк UI-статуса; `kind` по умолчанию `"status"`. */
export type OnMeta = (meta: string, kind?: MetaKind, info?: RetractInfo) => void;
/** Вид текстового чанка модели: промежуточная нарация или финальный ответ. */
export type ChunkKind = "answer" | "narration";
/** Колбэк текста модели; `kind` — `"narration"` для текста перед tool batch. */
export type OnChunk = (chunk: string, kind?: ChunkKind) => void;

/**
 * Семантический класс блока промпта — резолвер переполнения обрабатывает
 * инструкции/карту особо, когда они рвут системный бюджет.
 */
export type PromptBlockKind = "instructions" | "project-map";

/**
 * Профиль системного промпта (S-04). `service-job` — короткая поверхность для
 * одной задачи сервиса: без карты проекта, скиллов, AGENTS.md и харнесс-директив.
 * `service-interactive` — короткая поверхность для интерактивного хода
 * `mma serve`: честный tool-контракт и question-flow без REPL-директив.
 * `full` — поверхность REPL/web/one-shot. `large` — тот же `full` плюс строки
 * богатого контекста для больших окон (платформа, MCP, языки): малая модель
 * в них тонет, большой — недополучает без них (L5). Выбор — через
 * `config.promptProfile` (`auto` — класс по окну контекста); сервисные
 * профили выставляет сам сервис, в config они не входят.
 */
export type PromptProfile = "full" | "service-job" | "service-interactive" | "large";

/** Блок системного промпта: контент, приоритет, оценка токенов. */
export interface PromptBlock {
  content: string;
  /**
   * Владелец блока (INV-1/17): `core`, имя модуля (`indexer`, `skills`), `plugin`, … .
   * Лог деградации называет владельца, а не режет первые строки контента.
   */
  source?: string;
  /** Человекочитаемое имя блока для лога («project map», «AGENTS.md», «model»). */
  label?: string;
  priority: "critical" | "high" | "normal" | "low";
  essential: boolean;
  estimatedTokens: number;
  kind?: PromptBlockKind;
  /**
   * Блок имеет смысл только при активном теге тулов (напр. `browser`).
   * `undefined`/пусто — блок не зависит от сужения набора.
   */
  requiresTags?: string[];
  /**
   * Блок меняется внутри хода (план, загруженные скиллы). Ставится в хвост
   * системного промпта, чтобы не рвать prefix-cache стабильных секций.
   */
  tail?: boolean;
  /**
   * Блок работает неполно (INV-6/17): не влез в бюджет, модуль деградировал и т.п.
   * `reason` — почему, для лога и `/sysprompt`.
   */
  degraded?: { reason: string };
}

/** Изменение одного источника инструкций (для события в session.jsonl). */
export interface InstructionSourceChange {
  label: string;
  action: "added" | "changed" | "removed";
}

/** Данные события `instructions_updated` (INV-IS-3, без содержимого файлов). */
export interface InstructionLogInfo {
  fingerprint: string;
  changes: InstructionSourceChange[];
}

/** Статус вызова тула. */
export type ToolCallStatus = "done" | "failed" | "skipped";

/** Вызов тула от модели: id, имя, аргументы. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

/** Событие тула для UI (старт/конец, длительность, дельта контекста). */
export interface ToolEvent {
  type: "start" | "end";
  tool: string;
  args: Record<string, unknown>;
  /** id вызова тула (если известен) — для точного спаривания start/end. */
  callId?: string;
  icon?: string;
  duration?: number;
  error?: boolean;
  ctxDelta?: number;
  /** Абсолютное заполнение окна субагента (отдельно от дельты родителя). */
  context?: { used: number; limit: number };
  /** Сырое тело результата на `end`; рендереры режут/чистят перед показом. */
  output?: string;
  /**
   * Ref'ы сохранённых изображений тулов (session `<id>/images/`) — веб рисует
   * их как URL, история сохраняет для replay.
   */
  imageRefs?: import("../modules/session/image-store").ToolImageRef[];
  /**
   * Model data-URL'ы из `ToolResult.images` — фолбэк live-показа без персиста
   * (шифрованная сессия: картинки не пишутся на диск).
   */
  images?: import("../llm/provider").ImageUrlPart[];
  /** Накопленная стоимость сессии в USD на момент конца тула (если цена известна). */
  costUsd?: number;
  /** Провайдер вызова тула (мультипровайдерный режим). */
  provider?: string;
  /** Модель вызова тула. */
  model?: string;
}

/** Фазы жизни агента для рендерера (управление спиннером). */
export type AgentPhase = "thinking" | "done";

/**
 * Фактическая ступень reasoning текущей итерации (INV-R9). Едет вместе с
 * фазой `thinking`, чтобы поверхности показали уровень ДО генерации.
 * `level === undefined` — механизм не применяется, решает бэкенд (`default`).
 */
export interface ReasoningPhaseInfo {
  level?: string;
  strategy?: string;
  /** `policy` | `agent_override` | `fixed` | `none`. */
  source: string;
}

/** Колбэк смены фазы: необязательная ступень reasoning. */
export type OnPhase = (phase: AgentPhase, info?: ReasoningPhaseInfo) => void;

/** Результат тула: успех, вывод, id вызова. */
export interface ToolResult {
  success: boolean;
  output: string;
  toolCallId?: string;
}

/** Ответ LLM: текст, вызовы тулов или reasoning. */
export type LLMResponse =
  | { type: "text"; content: string }
  | { type: "tool_call"; calls: ToolCall[] }
  | { type: "reasoning"; content: string };

/** Контекст агента: состояние, конфиг, сообщения, счётчик итераций. */
export interface AgentContext {
  state: AgentState;
  config: import("../config/types").AppConfig;
  messages: Array<{ role: string; content: string | import("../llm/provider").ContentPart[] }>;
  toolResults: ToolResult[];
  iterationCount: number;
  currentStep?: number;
  totalSteps?: number;
}

/** Вердикт детектора халлюцинаций: pass/warn/retry/block. */
export interface HallucinationResult {
  status: "pass" | "warn" | "retry" | "block";
  reason?: string;
}

/**
 * Сегментная разбивка контекста по частям (для полосы в UI/сайдбаре).
 * Инвариант: `system + tools + history === used` (system — часть сообщений),
 * `reserve` — отдельный бюджет ответа, `free` — остаток бюджета истории.
 */
export interface ContextBreakdown {
  /** Токены системного сообщения (промпт, AGENTS.md). */
  system: number;
  /** Токены определений тулов (схемы JSON). */
  tools: number;
  /** Токены сообщений истории (всё, кроме system). */
  history: number;
  /** Всего занято = system + tools + history. */
  used: number;
  /** Бюджет системного промпта. */
  systemBudget: number;
  /** Бюджет истории. */
  historyBudget: number;
  /** Зарезервировано под ответ модели. */
  reserve: number;
  /** Свободный остаток бюджета истории (не ниже нуля). */
  free: number;
  /** Полное окно контекста. */
  window: number;
  /**
   * Контекст не помещается в окно (`used > window`). Клэмп процента в UI прячет
   * перегрузку, поэтому флаг отдаётся явно: оператор должен видеть, что
   * compaction не справляется.
   */
  overcommitted: boolean;
}

/**
 * Составляющая оценки качества контекста: нормированный фактор и его вес.
 * `factor` 0..1 (больше — лучше), `weight` — доля в итоговой оценке.
 */
export interface ContextQualityPart {
  key: "load" | "compaction" | "errors" | "freshness";
  factor: number;
  weight: number;
}

/** Разбор оценки качества контекста: итог 0..100 и его составляющие. */
export interface ContextQualityBreakdown {
  total: number;
  parts: ContextQualityPart[];
}

/**
 * Причина принудительного завершения хода харнессом: дубль-петля,
 * серия провальных пакетов или исчерпание итераций.
 */
export type StopReason = "duplicate" | "failed_batches" | "max_iters" | "silent" | "stalled" | "cost_budget" | "soft_tool_budget";

/** Скорость одного LLM-вызова: completion-токены за время декодирования. */
export interface LlmCallSpeed {
  completionTokens: number;
  /** От первого контентного чанка до конца вызова (мс), без префилла/TTFT. */
  decodeMs: number;
  source: "api" | "estimate";
}

/** Агрегат скорости генерации за ход: Σ токенов / Σ decodeMs. */
export interface LlmSpeedSnapshot {
  completionTokens: number;
  decodeMs: number;
  calls: LlmCallSpeed[];
}

/** Итог прогона: успех, текст, токены, стоимость, качество контекста. */
export interface AgentResult {
  success: boolean;
  /**
   * Ход был прерван пользователем (`shutdown`/AbortError), а не завершён
   * штатно. `success` при обрыве остаётся `false`, но потребители показывают
   * «остановлено», а не «ошибку» (веб-лента, CLI).
   */
  interrupted?: boolean;
  /**
   * Харнесс завершил ход принудительно (дубль-петля / серия провалов /
   * исчерпание итераций). Ответ — лучшее из собранного, без проверки тулами.
   */
  stopReason?: StopReason;
  text: string;
  error?: string;
  iterationCount: number;
  contextUsed?: number;
  contextLimit?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  /** Накопленная стоимость сессии в USD (нет, если цена модели неизвестна). */
  totalCost?: number;
  /** Разбивка стоимости по провайдерам (только с ценами, по убыванию). */
  costBreakdown?: Array<{ provider: string; cost: number }>;
  /** Статистика кеша промпта за прогон (провайдерская или client-side). */
  cache?: {
    cachedTokens: number;
    uncachedTokens: number;
    cacheWriteTokens: number;
    /**
     * cached / (cached + uncached), 0..1. Отсутствует, когда провайдер не
     * сообщил cache-токенов: «нет данных» — не «промах». Потребители (сайдбар,
     * футер CLI) обязаны в этом случае показывать прочерк, а не `0%`.
     */
    hitRate?: number;
    /** Экономия в USD относительно полной input-цены (если цена известна). */
    saved?: number;
    /** Стабильность префикса последней итерации (0..1), client-side. */
    prefixStable?: number;
    /** Причина расхождения префикса. */
    prefixCause?: string;
    /** Источник кеш-данных. */
    source: "api" | "derived" | "none";
  };
  compactionCount?: number;
  contextQuality?: number;
  /** Разбор оценки качества контекста (составляющие + веса). */
  contextQualityBreakdown?: ContextQualityBreakdown;
  /** Сегментная разбивка контекста (system/tools/history/reserve/free). */
  contextBreakdown?: ContextBreakdown;
  /** Провайдер этого прогона. */
  provider?: string;
  /** Модель этого прогона. */
  model?: string;
  /** Полная длительность в миллисекундах (wall-clock). */
  durationMs?: number;
  /** Длительность LLM-вызовов в мс (без исполнения тулов). */
  llmDurationMs?: number;
  /** Скорость генерации за ход (decode без префилла); нет, если нечего считать. */
  llmSpeed?: LlmSpeedSnapshot;
}
