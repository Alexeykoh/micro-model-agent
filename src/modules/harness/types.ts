// Типы `HarnessView` — контракт из docs/specs/2026-12-01-harness-inspect-design.md §3.
//
// Один тип на show/diff/validate. Модуль чистый: здесь только модель данных,
// без I/O и без импортов ядра (INV-3/4).
export type HarnessSourceKind = "session" | "live";

/** Насколько поле вообще восстановимо из источника. */
export type Coverage = "full" | "partial" | "names" | "count" | "none";

/** Откуда взято представление. */
export interface HarnessSource {
  kind: HarnessSourceKind;
  /** Только session. */
  sessionId?: string;
  name?: string;
  /** Только session: `llm_request.requestId`. */
  requestId?: string;
  /** session: `llm_request.ts`; live: момент сборки. */
  ts: string;
  /** live: `config.provider.type`; session: `session_start.environment.provider.type`. */
  provider?: string;
}

/** Блок системного промпта (разбивка из `context`/`getSystemPromptInfo`). */
export interface HarnessBlock {
  label: string;
  priority: string;
  tokens: number;
  included: boolean;
}

/** Эффективный системный промпт и его корреляторы. */
export interface HarnessSystem {
  /** 16 hex SHA-256 — тот же коррелятор, что `systemHash()` в `src/llm/request-snapshot.ts`. */
  sha256: string;
  /** Длина полного system до клипа. */
  chars: number;
  /** Полный текст; отсутствует, если он не восстановим (клип без совпавшего хэша). */
  text?: string;
  clipped: boolean;
  /** live: `getSystemPromptInfo().tokenCount`; session: `context.systemTokens`. */
  tokens?: number;
  /** live: `resolveSystemBudget(config)`; session: `context.systemBudget`. */
  budget?: number;
  blocks: HarnessBlock[] | null;
}

/** Тул в схеме запроса. */
export interface HarnessTool {
  name: string;
  /** ≤600 символов — тот же кап, что `SNAPSHOT_LIMITS.toolDescription`. */
  description?: string;
  descriptionClipped?: boolean;
  /** 16 hex от `JSON.stringify(parameters)`; нет в старых логах. */
  parametersSha256?: string;
  parametersChars?: number;
}

/** Скиллы: сколько есть и какие имена (тела в harness-представление не входят). */
export interface HarnessSkills {
  available: number | null;
  names: string[] | null;
}

/** Память: число преференсов и размеры append-only файлов. */
export interface HarnessMemory {
  preferences: number | null;
  files: Array<{ name: string; bytes: number }> | null;
}

/** Релевантный срез конфига. */
export interface HarnessConfig {
  provider?: string;
  model?: string;
  contextWindow?: number;
  promptProfile?: string;
  defaultTags?: string[];
  alwaysOn?: string[];
}

/** Параметры LLM-вызова, влияющие на поведение модели. */
export interface HarnessParams {
  model?: string;
  stream?: boolean;
  maxTokens?: number;
  temperature?: number;
  reasoning?: string;
  toolChoice?: string;
}

/** Предупреждение источника: стабильный английский код, текст локализует CLI. */
export interface HarnessWarning {
  code: string;
  detail?: string;
}

/** Покрытие секций: diff сравнивает только поля, где обе стороны не `none`. */
export interface HarnessCoverage {
  system: Coverage;
  blocks: Coverage;
  tools: Coverage;
  skills: Coverage;
  memory: Coverage;
  config: Coverage;
}

/** Единая форма данных для `show`/`diff`/`validate`. */
export interface HarnessView {
  schema: "mma.harness/1";
  source: HarnessSource;
  coverage: HarnessCoverage;
  system: HarnessSystem;
  tools: HarnessTool[];
  params?: HarnessParams;
  skills?: HarnessSkills;
  memory?: HarnessMemory;
  config?: HarnessConfig;
  warnings: HarnessWarning[];
}

/** Версия схемы: ровно одно значение, чтобы сериализация не разъезжалась. */
export const HARNESS_SCHEMA = "mma.harness/1" as const;
