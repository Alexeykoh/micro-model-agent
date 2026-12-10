/** Контракты тулов: определения, контекст, результаты, хуки плагинов. */

import type {
  ChangeEntry,
  ListOptions,
  UndoOptions,
  UndoResult,
} from "../modules/changes/types";
import type { ToolSecurityDecl } from "./security-decl";
export type { ToolCapability, ToolSecurityDecl } from "./security-decl";

/** Журнал правок файлов: snapshot до/после тула и откат (модуль `changes`). */
export interface FileChangesPort {
  beginTurn(sessionId: string): void;
  captureBefore(ctx: ToolContext, tool: ToolDefinition, call: ToolCall): void;
  captureAfter(callId: string, success: boolean): void;
  cancel(callId: string): void;
  clear(): void;
  list(options: ListOptions): ChangeEntry[];
  undo(options: UndoOptions): UndoResult;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /**
   * Декларация возможностей и аргументов-политик (INV-9/10): без неё enforcement
   * не применит общие правила в одной точке (`ToolExecutor.execute`).
   */
  security: ToolSecurityDecl;
  /** Иконка в заголовке тула. Без неё — маркер из `toolMarker()`. */
  icon?: string;
  tags?: string[];
  /**
   * Тулы вне tag-фильтрации: структурные (plan/todo/verify/project_map/…)
   * alwaysOn, чтобы сужение набора не ломало план и LSP-проверки.
   */
  alwaysOn?: boolean;
  /** Интерактивный тул: ждёт ввода пользователя, без таймаута выполнения. */
  interactive?: boolean;
  /**
   * Таймаут тула в мс. Дефолт — TOOL_EXECUTION_TIMEOUT_MS (60с) исполнителя
   * (см. `src/config/timeouts.ts`).
   * Для тулов с несколькими LLM-вызовами (напр. chunk_query) на медленных провайдерах.
   * Может быть функцией от контекста — для тулов, чей таймаут берётся из конфига
   * (напр. subagent.timeoutMs).
   */
  timeoutMs?: number | ((ctx: ToolContext) => number);
  /**
   * Тул сам ограничивает размер вывода (лимиты строк/записей/хвоста).
   * Усечение по бюджету к таким тулам применять нельзя: почти полный контекст
   * резал read_file до ~2K символов, и модель бесконечно перечитывала файл.
   */
  boundedOutput?: boolean;
  /**
   * Детерминированный read-only тул: исполнитель мемоизирует успешные результаты
   * (ключ — сессия + имя + аргументы, TTL 120с) и отдаёт повторы без перезапуска.
   * Помечать только немутирующие тулы со стабильным выводом; любое некешируемое
   * выполнение сбрасывает мемо. Для модели поведение не меняется.
   */
  cacheable?: boolean;
  /**
   * Тул сам управляет мемо через `ctx.toolExecutor` (`memoGet`/`memoSet`/
   * `memoInvalidate`), т.к. кешируемость зависит от аргументов (bash: `npm view`
   * кешируем, `npm publish` — нет). Исполнитель автосброс для таких тулов
   * пропускает — инвалидация на самом туле.
   */
  manualMemo?: boolean;
  /**
   * Тул можно выполнять конкурентно с соседями по batch'у (один ход модели).
   * `ToolBatchExecutor` группирует подряд идущие такие вызовы (≥2) и запускает
   * их через `Promise.all` на изолированных `ToolExecutor.fork()`. Помечать
   * только тулы без общего мутабельного состояния (subagent — свой контекст и
   * scope на форке). Остальные остаются строго последовательными.
   */
  parallelizable?: boolean;
  handler: (ctx: ToolContext, args: Record<string, unknown>) => Promise<ToolResult>;
}

/** Область видимости тула: разрешённые и read-only файлы. */
export interface ToolScope {
  allowed_files: string[];
  read_only_files: string[];
}

/** Контекст выполнения тула: конфиг, провайдер, логгер, сессия, скоуп. */
export interface ToolContext {
  config: import("../config/types").AppConfig;
  baseDir: string;
  logger: import("../logger/app-logger").Logger;
  scope?: ToolScope;
  llmProvider?: import("../llm/provider").LLMProvider;
  toolExecutor?: import("./executor").ToolExecutor;
  contextManager?: import("../core/context/manager").ContextManager;
  /**
   * Возможности АКТИВНОЙ модели (пресет + живой пробник + override конфига).
   * Тулы, зависящие от способностей модели (browser vision, аттачи картинок),
   * читают это вместо угадывания по имени модели.
   */
  capabilities?: import("../config/types").ModelCapabilities;
  capabilitiesProbeRef?: { probe?: import("../config/types").ModelCapabilities };
  sessionHistory?: {
    append(type: string, content: unknown): Promise<void>;
  };
  /** События плана/директив/context editing в session.jsonl (post-mortem). */
  sessionLog?: import("./session-log-port").SessionLogPort;
  /** Журнал прогонов субагентов (`type:"subagent"`, см. `subagent-runs.ts`). */
  subagentLog?: (event: import("./subagent-runs").SubagentRunEvent) => void;
  /**
   * Приёмник диагностик fail-open путей тула (INV-15). Ставит
   * `ToolExecutor.setDiagnosticSink`; admission и подобные best-effort швы
   * эмитят сюда различимый сигнал для `session.jsonl`.
   */
  onDiagnostic?: (diag: import("../output/types").Diagnostic) => void;
  /**
   * Headless one-shot: интерактивные тулы (question/approve) падают сразу,
   * не блокируясь на stdin; агент завершается на первом финальном ответе.
   */
  exitOnComplete?: boolean;
  /** Текущая глубина рекурсии субагентов. */
  recursionDepth?: number;
  /** ID сессии для аудит-лога. */
  sessionId?: string;
  /** Счётчик файловых операций для rate limiting. */
  fileOperationsCount?: number;
  /** Контекст сессии для изоляции. */
  sessionContext?: import("../modules/security/session-isolation").SessionContext;
  /**
   * Одноразовые разрешения `approve` на запись в защищённый путь. Хранилище
   * создаёт bootstrap (per-process), минтит разрешение только тул `approve`
   * после ответа пользователя, а читает enforcement (`checkToolPath`); текст
   * модели не участвует (закрытый долг `approve-marker-not-authoritative`).
   */
  approvals?: import("../core/approvals").ApprovalStore;
  /** Скиллы текущей сессии (форк шаблона); без него — процессный инстанс. */
  skillsModule?: import("../modules/skills/module").SkillsModule;
  /**
   * ID выполняемого tool call. Ставит исполнитель, чтобы долгие тулы
   * (напр. bash) можно было убить по таймауту.
   */
  activeCallId?: string;
  /**
   * Abort-сигнал текущего вызова (ставит `ToolExecutor.execute`). Субагент
   * подписывается на него, чтобы стоп родительского хода останавливал и его.
   */
  abortSignal?: AbortSignal;
  /**
   * Общий мутабельный массив тегов, включённых on-demand через `enable_tools`.
   * Цикл агента перечитывает его каждую итерацию для пересчёта видимого LLM
   * набора. Пустой при выключенном on-demand — getAllForLLM отдаёт всё (legacy).
   */
  activeToolTags?: string[];
  /** Ручные per-session on/off тулов (`mma web` → Tools); allowlist главнее. */
  toolOverrides?: { enabled?: string[]; disabled?: string[] };
  /** `false` — экспериментальные тулы жёстко выключены на поверхности (субагент). */
  experimentalToolsEnabled?: boolean;
  /**
   * Строгий allowlist тулов на ход/сессию. Когда задан, модели видны и
   * исполнимы ТОЛЬКО эти имена — `alwaysOn` и теги его НЕ обходят.
   * Для онбординга (запрет трогать репозиторий). Undefined — обычный tag-отбор.
   */
  toolAllowlist?: string[];
  /**
   * Когда задан, write_file/edit_file пишут только в эти абсолютные пути
   * (без учёта регистра); онбординг `init` — только AGENTS.md.
   */
  writePathAllowlist?: string[];
  destructiveScope?: import("./destructive-scope").DestructiveScope;
  /**
   * Повторная проверка пути НЕПОСРЕДСТВЕННО перед файловой операцией (TOCTOU):
   * между первой проверкой и `write/rename/unlink` симлинк может быть
   * подменён. Хук ставит `ToolExecutor` из той же политики, что и `pathArgs`;
   * хендлер политику не реализует (INV-9/10).
   */
  pathGuard?: { recheck(path: string): ToolResult | undefined };
  /** Онбординг: ставит `meet_done`, несёт guide-блок для снятия при выходе. */
  onboarding?: { done: boolean; block?: import("../core/types").PromptBlock };
  /**
   * Опциональный cleanup при таймауте/аборте тула. Для subagent — восстановить
   * скоуп родителя, даже если `finally` агента не отработал (брошенный промис).
   */
  cleanup?: () => void;
  /**
   * Тестовый шов — фабрика инстанса субагента (моки Bun-модулей глобальны
   * на процесс, vi.mock для класса Agent не годится).
   */
  agentFactory?: (deps: unknown) => {
    run(
      task: string,
      onChunk?: (chunk: string) => void,
      onMeta?: (
        meta: string,
        kind?: "tool" | "status" | "retract",
        info?: import("../core/types").RetractInfo,
      ) => void,
      onTool?: (ev: import("../core/types").ToolEvent) => void,
      onPhase?: (phase: import("../core/types").AgentPhase) => void,
      onReasoning?: (reasoning: string) => void,
    ): Promise<import("../core/types").AgentResult>;
    /** Остановка прогона (реальный Agent); в тестовых моках опционален. */
    shutdown?(sessionId?: string, stopSubagents?: boolean): void;
  };
  /**
   * Менеджер сессий — метаданные активной сессии для тулов.
   * Добавлен для session_info; минимален во избежание циклических зависимостей.
   */
  sessionManager?: {
    getActiveMeta(): {
      id: string;
      name: string;
      model?: string;
      contextWindow?: number;
      messageCount: number;
      createdAt: string;
      updatedAt: string;
    } | null;
  };
  /**
   * Терминал-независимая поверхность промпта для интерактивных тулов. REPL
   * ставит свою на время вопроса; в headless undefined — тулы падают
   * на legacy readline-путь.
   */
  promptIO?: import("./prompt-io").PromptIO;
  /**
   * Хост черновиков capabilities (`define_capability`). Ставится bootstrap'ом;
   * в тестах и headless без blackboard — undefined, и тул честно отвечает, что
   * недоступен. Узкий интерфейс: контекст тулов не знает про загрузчик плагинов.
   */
  pluginDrafts?: import("../modules/plugins/drafts").DraftHost;
  /**
   * Приёмник событий прогонов субагентов (ставит веб-поверхность). Позволяет
   * показать ход дочернего агента, не превращая его в сессию. Fail-open:
   * `emit` вызывается через {@link emitSubagentEvent}, ошибки глотаются.
   */
  subagentRuns?: import("./subagent-runs").SubagentRunSink;
  fileChanges?: FileChangesPort;
  /** Индекс страниц: хендлы и якоря, без путей к файлам (Evidence Handle). */
  evidence?: import("../core/api/evidence").EvidencePort;
  managedPolicy?: import("../modules/build/policy").ManagedPolicyState;
}

/** Результат тула: успех, вывод, вложения, артефакты. */
export interface ToolResult {
  success: boolean;
  output: string;
  /** Производный от защищённого содержимого (ответ субагента): контекст пометит taint. */
  taint?: boolean;
  /** Абсолютное заполнение окна субагента (не смешивается с ctxDelta). */
  context?: import("./subagent-runs").SubagentContextState;
  toolCallId?: string;
  display?: string;
  data?: Record<string, unknown>; // data: machine-readable result signature
  diff?: string;
  /**
   * Изображения, произведённые тулом (например, browser screenshot или
   * будущий рендер графика). Доставляются модели отдельным user-сообщением
   * (см. `queueToolImages`), а НЕ строкой base64 внутри `output`: в
   * `role:"tool"` content по контракту OpenAI/Jinja — только текст.
   */
  images?: import("../llm/provider").ImageUrlPart[];
  /**
   * Полноразмерные ассеты для персиста и показа (диск/веб-лента). Модель
   * получает `images` (может быть ресайзнут); вебу и истории нужны оригинальные
   * байты. Заполняется тулом, спаривается ядром в `imageRefs` после записи.
   */
  imageFiles?: import("../modules/session/image-store").ToolImageAsset[];
  /**
   * Ref'ы сохранённых картинок — заполняет ядро после персиста
   * (`SessionLogger.persistToolImages`); читают forwarder и session.jsonl.
   */
  imageRefs?: import("../modules/session/image-store").ToolImageRef[];
  /**
   * True, если `onBeforeTool` плагина отклонил вызов до запуска тула.
   * Это `success:false`, но НЕ признак сломанного действия — плагин может
   * ограждать порядок/скоуп/безопасность. Такие вызовы исключать из учёта
   * failures/retry (иначе транзиентный гард навсегда отучит агента
   * повторять корректное действие).
   */
  blocked?: boolean;
  /** Абсолютный путь сохранённого артефакта (subagent result_mode:"file"). */
  artifactPath?: string;
  /** Токены прогона субагента (атрибуция стоимости по expert_tag). */
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /**
   * Структурированная ошибка: код, повторяемость, подсказка. Отдельное
   * model-facing поле — доставляется модели компактной директивой, но НЕ
   * протекает в чат (см. `appendErrorMeta`).
   */
  errorMeta?: { code: string; retryable?: boolean; hint?: string };
}

/** Вызов тула: id, имя, аргументы. */
export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}
export type { PluginHook, PluginManager } from "./plugin-types";
