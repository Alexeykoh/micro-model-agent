/**
 * Контракты движка DLP `data-policy`: класс данных, находка, конфиг, целевой
 * судья и интерфейс `EgressGuard` (спека `2026-10-19-corporate-data-policy-design.md`).
 *
 * Модуль не зависит от `security.paths.enabled`/`security.network.enabled`:
 * выключение чужого флага не должно открывать утечку (INV-D2/D5).
 */

/** Класс обнаруженных данных (одна ось политики на класс). */
export type DataClass = "path" | "machine" | "env" | "secret" | "pii" | "file-content";

/** Все допустимые классы данных (порядок — для валидации/UI). */
export const DATA_CLASSES: readonly DataClass[] = [
  "path",
  "machine",
  "env",
  "secret",
  "pii",
  "file-content",
];

/** Действие политики для класса данных. */
export type PolicyAction = "allow" | "audit" | "redact" | "block";

/** Пользовательское regex-правило детектора. */
export interface CustomRule {
  name: string;
  pattern: string;
  flags?: string;
  dataClass?: DataClass;
  confidence?: number;
}

/** Целевое измерение egress: наружу к провайдеру или клиенту API. */
export type EgressKind = "provider" | "api";

/** Вердикт доверия к цели. `provider` — по распарсенному хосту (§6.2). */
export interface EgressTarget {
  kind: EgressKind;
  /** Для `provider`: цель доверенная (loopback/allowlist). Для `api`: loopback-клиент webui. */
  trusted: boolean;
  /** Распарсенный host провайдера, если применимо (диагностика/лог). */
  host?: string;
}

/** Найденный фрагмент. Позиции — по исходной строке (нормализация их не смещает). */
export interface Finding {
  dataClass: DataClass;
  /** Точный вид: `windows-abs`, `snils`, `email`, `hostname`, … */
  kind: string;
  /** Индекс начала (в код-поинтах исходной строки). */
  start: number;
  /** Индекс конца (эксклюзивный). */
  end: number;
  /** 0..1 — уверенность детектора (контекстные PII < 1). */
  confidence: number;
  /** Псевдонимизировать (tokens) vs маскировать без восстановления. */
  redact: boolean;
  /** Скрытый путь, запрещённый к отправке внешнему (`providerBlockGlobs`, D2). */
  hidden?: boolean;
}

/** Поверхность исходящего запроса, на которой найдено значение. */
export type EgressSurface = "message" | "tool";

/**
 * Позиционная находка редакции (U21): где именно в исходящем запросе DLP
 * вычистил значение. Оригинала и token id здесь нет (INV-DLP-1): `replacement` —
 * только метка маски, `preview` — маскированный отпечаток секрета.
 */
export interface EgressHit {
  dataClass: DataClass;
  kind: string;
  surface: EgressSurface;
  /** Индекс сообщения (`surface: "message"`). */
  messageIdx?: number;
  /** Роль сообщения (`user`, `system`, `assistant`, `tool`). */
  role?: string;
  /** Имя тула (`surface: "tool"`). */
  tool?: string;
  /** Путь к строке внутри сообщения/дефиниции: `content`, `description`, … */
  field?: string;
  /** Начало диапазона в исходной строке (код-поинты). */
  start: number;
  /** Конец диапазона (эксклюзивный). */
  end: number;
  /** Чем заменено: метка маски/псевдонима, без id (`[PII]`, `‹PATH›`). */
  replacement: string;
  /**
   * Видимый в отправленном запросе текст замены, уже без token id
   * (`<PATH:hex>` → `‹PATH›`): то, что реально увидел провайдер. Оригинала и
   * token id не содержит; для находок в режиме `audit` не заполняется.
   */
  outText?: string;
  /** Маскированный отпечаток значения (только секреты). */
  preview?: string;
}

/** Псевдоним одной находки: только для дедупликации в журнале хода. */
export interface EgressTokenRef {
  dataClass: DataClass;
  kind: string;
  token: string;
  /**
   * Маскированный отпечаток значения (`sk-p…a2`): производное, не оригинал.
   * Заполняется только для `dataClass === "secret"` (INV-DLP-6).
   */
  preview?: string;
}

/** Диагностика (только метаданные, без оригинала) — INV-15/§9. */
export interface GuardDiagnostic {
  module: "security.data-policy";
  operation: string;
  kind: string;
  /** `redacted` — замаскировано; `audited` — только зафиксировано; `aborted` — fail-closed; `passed` — чисто. */
  outcome: "redacted" | "audited" | "aborted" | "passed";
  count?: number;
  /** Причина отказа классификатора (для `aborted`/`passed`; без значений). */
  cause?: string;
  /** Сессия вызова (E1); без неё журнал хода диагностику игнорирует. */
  sessionId?: string;
  /** Цель egress: провайдер/API, доверие, хост. */
  target?: EgressTarget;
  /** Счётчики по классам за вызов (включая повторы). */
  stats?: Partial<Record<DataClass, number>>;
  /** Псевдонимы находок; наружу (SSE/история/лог) не попадают. */
  tokens?: EgressTokenRef[];
  /** Позиционные находки редакции за вызов (без оригиналов, U21). */
  hits?: EgressHit[];
}

/**
 * Детализация секретов за ход: публичный вид, счётчик и маскированные
 * отпечатки. Оригиналов и token id здесь нет (INV-DLP-1/6).
 */
export interface SecretKindSummary {
  kind: string;
  count: number;
  previews: string[];
}

/**
 * Агрегат DLP-редакции за ход — единственная форма, которая уходит в SSE и
 * `session.jsonl`. Без оригиналов и token id (INV-DLP-1).
 */
export interface EgressTurnSummary {
  /** Уникальные отредактированные значения. */
  total: number;
  /** По классам (уникальные значения; секреты — max per kind). */
  stats: Partial<Record<DataClass, number>>;
  /** Виды находок по классам (`email`, `phone`, `windows-abs`, …). */
  kinds: Partial<Record<DataClass, string[]>>;
  /** Детализация секретов: тип + маскированные отпечатки (INV-DLP-6…8). */
  secrets?: SecretKindSummary[];
  /**
   * Позиционная детализация (U21): где именно вычищено значение. Капнуто
   * `MAX_TURN_HITS`; избыток виден в `hitsTruncated`.
   */
  hits?: EgressHit[];
  /** Сколько находок не поместилось в кап `hits`. */
  hitsTruncated?: number;
  /** Ход содержал находки только в режиме аудита (payload не менялся). */
  audit?: boolean;
  /** Назначение: внешний/локальный провайдер + хост. */
  targets: Array<{ kind: "provider"; trusted: boolean; host?: string }>;
}

/** Конфиг политики (`security.dataPolicy.*`). */
export interface DataPolicyConfig {
  /** Мастер-выключатель (kill-switch, R9): false — движок не вмешивается. */
  enabled: boolean;
  /** Режим путей: `prefix` — прятать корень, остаток сохранять; `full` — весь путь. */
  pathMode: "prefix" | "full";
  /** Псевдонимизация (обратимая) вместо чистой маски. */
  pseudonymize: boolean;
  /** Что применять к внешнему провайдеру. */
  egress: {
    paths: boolean;
    machine: boolean;
    env: boolean;
    pii: boolean;
    fileContent: boolean;
    /**
     * Маскировать секреты на egress (INV-S5 спеки
     * `2026-10-20-dlp-secret-masking-precision-design.md`). По умолчанию `true`:
     * секрет не отдаётся даже доверенной цели (loopback) — §6 спеки 2026-10-19.
     * Оператор с полностью локальным стеком выключает ключ осознанно.
     */
    secrets: boolean;
  };
  /** Доверенные хосты провайдера (loopback всегда доверенный). */
  trustedHosts: string[];
  /**
   * API-клиент с loopback-адреса видит реальные пути/PII (webui оператора).
   * `false` — строгий режим для всех клиентов (проброс портов, корпоративная политика).
   */
  trustLocalClients: boolean;
  /** Glob-пути, скрытые от API-клиента (→ 404). */
  apiHiddenGlobs: string[];
  /** Glob-пути, не отправляемые внешнему провайдеру (дефолт — супермножество). */
  providerBlockGlobs: string[];
  /** Уходить ли изображениями/частями к внешнему провайдеру. */
  allowImagesToExternal: boolean;
  /** Порождать fail-closed abort при ошибке классификатора (INV-D4). */
  failClosed: boolean;
  /** Порог уверенности для контекстных PII (0..1). */
  minConfidence: number;
  /** Режим слоя: `enforce` применяет действия, `audit` — только фиксирует находки. */
  mode: "enforce" | "audit";
  /** Явное действие политики по классу (перекрывает egress-флаги). */
  classActions: Partial<Record<DataClass, PolicyAction>>;
  /** Порог уверенности по классу (0.05..0.9), перекрывает minConfidence. */
  confidenceOverrides: Partial<Record<DataClass, number>>;
  /** Доп. имена полей, значения которых считаются PII. */
  sensitiveFields: string[];
  /** Доп. имена полей, значения которых считаются секретами. */
  secretFields: string[];
  /** Exact-match словарь: термины, маскируемые как PII. */
  sensitiveTerms: string[];
  /** Пользовательские regex-правила. */
  customRules: CustomRule[];
  /** Сканировать ответ провайдера перед отдачей в контекст/UI. */
  responseScan: boolean;
  /** Классы, вырезаемые из ответа провайдера. */
  responseClasses: DataClass[];
}

/** Итог санитизации LLM-вызова. */
export interface SanitizeChatResult<M, T> {
  messages: M[];
  tools?: T[];
  /** Было ли что-то изменено (для диагностики/лога). */
  changed: boolean;
  /** Счётчики по классам (только метаданные). */
  stats: Partial<Record<DataClass, number>>;
}

/**
 * Провайдер-независимый шов DLP (спека §3.1). Инъектится в `ProviderManager`
 * (E1) и в web/service (E2). Реализация — `modules/security/data-policy`.
 */
export interface EgressGuard<M = unknown, T = unknown> {
  readonly target: EgressTarget;
  /** Санитизировать исходящий LLM-вызов: сообщения + определения тулов. */
  sanitizeChat(messages: M[], tools?: T[]): SanitizeChatResult<M, T>;
  /** Ре-гидратировать плейсхолдеры в аргументах тула (INV-D5). */
  rehydrateArgs(rawArgs: string): string;
  /** Редактировать произвольный текст/структуру для API-клиента (E2). */
  filterClient<P>(payload: P): P;
  /** Response-side: отредактировать ответ провайдера (секреты/заданные классы). */
  filterOutput?(text: string): string;
  /** Диагностика: только метаданные, без оригинала (§9). */
  readonly onDiagnostic?: (d: GuardDiagnostic) => void;
}

// Поле `SecurityConfig.dataPolicy` объявлено здесь (module augmentation), чтобы не
// растить `config/types.ts` — он на потолке гейта ≤300 (правило 6, ceilings only shrink).
declare module "../../../config/types" {
  interface SecurityConfig {
    /** Корпоративный слой DLP (спека 2026-10-19): контроль egress путей/PII. */
    dataPolicy?: DataPolicyConfig;
  }
}
