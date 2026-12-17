/**
 * Контракты плагинов и хост-моста агента: модули, хуки жизненного цикла,
 * мост для управления прогоном из хоста (REPL/веб).
 */
import type { PromptBlock, AgentPhase, LLMResponse } from "../core/types";
import type { ClientTz } from "../core/prompt-facts";
import type { ToolDefinition, ToolCall, ToolResult } from "../tools/types";
import type { OutputEvent } from "../output/types";
import type { QueueDisplay } from "../runtime/run-pool/queued-message";
import type { WebActionRequest } from "./plugin-ui-types";

export type {
  UiAction,
  UiAnchor,
  UiBlock,
  UiCard,
  UiNode,
  WebActionOutcome,
  WebActionRequest,
  WebUiBridge,
  WebUiBridgeBinder,
} from "./plugin-ui-types";

export interface AgentModule {
  name: string;
  getSystemPromptBlock?(): PromptBlock | null;
  getToolDefinitions?(): ToolDefinition[];
  getPlugin?(): AgentPlugin;
}

export interface HostBridgeSubmitOptions {
  /** Data URL картинок к сообщению (`data:image/png;base64,...`). */
  images?: string[];
  /**
   * Сессия-владелец хода (split W10). `undefined` — активная сессия хоста.
   * Нужен вебу: вкладки шлют ходы параллельно, «активная» — понятие вкладки.
   */
  sessionId?: string;
  /** Часовой пояс клиента (B18b): доезжает до агента до хода. */
  clientTz?: ClientTz;
  /**
   * Режим отправки: `strip` — в очередь, `steer` — подмешать в текущий ход.
   * `chat` сохранён только для совместимости старых вызовов. Steer доступен
   * только web-пути с явным флагом; `HostBridge.submit` его не включает.
   */
  display?: QueueDisplay | "steer";
}

/**
 * Узкий API, который хост (REPL) отдаёт плагинам для управления агентом.
 * Регистрируется через `PluginManager.setHostBridge()` и подмешивается в
 * контекст каждого хука как `ctx.hostBridge`. Отсутствует в single-run
 * режиме и тестах без хоста.
 */
export interface HostBridge {
  /** True, пока агент обрабатывает ход. */
  isBusy(): boolean;
  /**
   * Отправить сообщение пользователя штатным входным путём хоста (как ввод
   * в REPL). Отклоняется, если агент занят. Резолвится по концу хода.
   */
  submit(text: string, opts?: HostBridgeSubmitOptions): Promise<unknown>;
  /** Прервать текущий прогон (no-op в простое). */
  interrupt(): void;
  /**
   * Подписка на шину вывода хоста (warn/error-логи, пробы провайдера).
   * Возвращает функцию отписки. Опционально, чтобы жили тестовые стабы.
   */
  subscribeOutput?(fn: (ev: OutputEvent) => void): () => void;
}

/** Итог завершённого прогона агента, передаётся в `AgentPlugin.onTurnEnd`. */
export interface TurnSummary {
  success: boolean;
  durationMs: number;
  textLength: number;
  toolCalls: number;
  interrupted?: boolean;
}

/**
 * Права, которые плагин **декларирует** для показа пользователю. Это описание
 * намерений, а не enforcement: код плагина исполняется в процессе агента и
 * де факто имеет те же возможности, что и харнесс (см. `docs/plugins.md`).
 */
export type PluginPermission =
  | "config:read"
  | "fs:read"
  | "fs:write"
  | "process"
  | "network"
  | "session:write"
  | "schedule";

/* Что плагин добавляет в харнесс (для UI и `mma plugins list`). */
export interface PluginProvides {
  /** Имена тулов, которые плагин отдал через `getToolDefinitions()`. */
  tools?: string[];
  /** Имена реализованных хуков; вычисляется ядром при регистрации. */
  hooks?: string[];
}

/**
 * Тип значения настройки плагина. Покрывает те же контролы, что веб-панель
 * уже умеет рисовать (`controlFor`): отдельные типы — отдельные инпуты.
 */
export type PluginSettingType = "string" | "number" | "boolean" | "enum" | "list" | "json";

/**
 * Манифест одной настройки плагина. Декларация для показа и валидации —
 * значения живут в своём файле (`settings.json` рядом с плагином).
 */
export interface PluginSettingDef {
  /** Ключ в файле настроек: `^[A-Za-z][A-Za-z0-9_]{0,63}$`, уникален в схеме. */
  key: string;
  type: PluginSettingType;
  /** Подпись в UI; fallback — key. */
  title?: string;
  /** Пояснение под строкой. */
  description?: string;
  /**
   * Заголовок секции в подстранице настроек (своя строка плагина, не i18n-ключ).
   * Ключи с одинаковым `group` идут вместе в порядке первого появления;
   * без `group` — в неявную первую секцию без заголовка (как раньше).
   */
  group?: string;
  /** Значение по умолчанию (валидируется по type, битое отбрасывается). */
  default?: unknown;
  /** Допустимые значения при `type: "enum"` (обязательно непустое). */
  enum?: string[];
  /** Границы при `type: "number"`. */
  min?: number;
  max?: number;
  /**
   * Секрет: в `GET` отдаётся как `""` (+ имя в `hasSecrets`), пустое значение
   * в `PUT` оставляет хранимое — тот же контракт, что env/headers у MCP.
   */
  secret?: boolean;
  placeholder?: string;
}

/**
 * Доступ к эффективным настройкам плагинов (дефолты + свой файл) из хук-контекста.
 * Подмешивается диспетчером как `ctx.settings`; значение вызывающего побеждает.
 */
export interface PluginSettingsAccess {
  /** Эффективные значения плагина по имени; пустой объект — настроек нет. */
  get(name: string): Record<string, unknown>;
}

/**
 * Контекстный пакет хук-контекста плагинов. Поля задают вызывающие стороны
 * (агент и диспетчер ядра), плагин читает известные ему ключи через
 * структурные подтипы (напр. `ctx.settings.get(this.name)`).
 */
export type PluginHookContext = Record<string, unknown>;

export type {
  PluginJobInfo,
  PluginJobSpec,
  PluginScheduler,
} from "./plugins/scheduler/types";

export interface AgentPlugin {
  name: string;
  priority?: number;
  isBuiltin?: boolean;
  /**
   * Системный хук модуля харнесса (`execution`, `lsp-check`, `session`,
   * `indexer` …), а не пользовательский плагин. Он не показывается как плагин
   * и не отключается из UI/CLI: код модуля уже загружен, а его выключение
   * меняет поведение харнесса, а не «выгружает плагин».
   */
  system?: boolean;
  /** Semver-версия плагина. Для дедупа (выигрывает старшая) и `mma plugins list`. */
  version?: string;
  /** Минимальная semver-версия MMA для запуска плагина. Несовместимые пропускаются загрузчиком. */
  minMmaVersion?: string;
  /** Откуда плагин: "builtin" | "global" | "project". Проставляет загрузчик/регистрация. */
  source?: "builtin" | "global" | "project";
  /** Человеческое описание (1–2 строки) — показывается в UI и листингах. */
  description?: string;
  /** Автор или организация. */
  author?: string;
  /** Домашняя страница/репозиторий. Только http(s), иначе отбрасывается. */
  homepage?: string;
  /** Права, которые плагин запрашивает (только декларация и показ). */
  permissions?: PluginPermission[];
  /**
   * Манифест настроек: декларация ключей, типов и дефолтов. Значения живут в
   * своём файле (`settings.json` рядом с плагином, см.
   * `settingsPathFor`), сюда попадают только через валидацию. Пустая или
   * отсутствующая схема = у плагина нет подстраницы настроек.
   */
  settingsSchema?: PluginSettingDef[];
  /** Что добавляет. `tools` заполняется ядром, `hooks` вычисляется при регистрации. */
  provides?: PluginProvides;
  /** Абсолютный путь к файлу плагина; проставляет загрузчик. */
  path?: string;
  /**
   * Тулы, которые плагин добавляет в харнесс (зеркалит `AgentModule`).
   *
   * Имя из определения **не** используется как есть: в реестр тул попадает под
   * `plugin__<плагин>__<тул>` (`pluginToolName`), получает тег `plugin:<плагин>`
   * и `alwaysOn: false` по умолчанию — тул достаётся через `enable_tools`.
   * `security.caps` обязательна: без неё определение отклоняется при регистрации
   * (enforcement читает декларацию в `ToolExecutor.execute()`). Коллизия имён с
   * ядром или другим плагином отбрасывает весь вклад плагина (см. `plugins/tools.ts`).
   *
   * Хуки при этом продолжают работать: тело плагина уже исполняется, а вклад в
   * тулы — самая безобидная часть.
   */
  getToolDefinitions?(): ToolDefinition[];
  /**
   * Вызывается один раз при загрузке плагина, до создания сессий. Здесь плагин
   * регистрирует задания через `ctx.scheduler`. `ctx.hostBridge` на этом этапе
   * ещё может отсутствовать — callback получает свежий контекст при тике.
   */
  onLoad?(ctx: PluginHookContext): void | Promise<void>;
  /** Добавить блок в системный промпт (выполняется один раз при построении). */
  onBuildPrompt?(): string | null;
  /**
   * Вернуть `false`, чтобы заблокировать вызов тула до исполнения, или строку —
   * заблокировать с явной причиной, видимой модели.
   */
  onBeforeTool?(ctx: PluginHookContext, call: ToolCall): boolean | string | Promise<boolean | string>;
  /** Выполняется после тула; может мутировать `result.output`. */
  onAfterTool?(ctx: PluginHookContext, call: ToolCall, result: ToolResult): void | Promise<void>;
  /** Перед каждым вызовом LLM. */
  onBeforeThink?(ctx: PluginHookContext): void;
  /** После ответа LLM; получает распарсенный ответ. */
  onAfterThink?(ctx: PluginHookContext, response: LLMResponse | null): void;
  /**
   * Перед принятием финального ответа. Непустая строка — причина отклонить
   * финал (директива модели) и продолжить ход. `null` — не мешать.
   */
  onBeforeFinal?(ctx: PluginHookContext, text: string): string | null | Promise<string | null>;
  /** Когда LLM вернула вызов тула. */
  onToolCall?(ctx: PluginHookContext): void;
  onError?(ctx: PluginHookContext, error: Error): void;
  onSessionStart?(ctx: PluginHookContext): void;
  onSessionEnd?(ctx: PluginHookContext): void;
  /** Жизненный цикл спиннера thinking: 'thinking' | 'done'. */
  onPhase?(ctx: PluginHookContext, phase: AgentPhase): void;
  /** Карточка тула открыта (до исполнения). */
  onToolStart?(ctx: PluginHookContext, call: ToolCall): void;
  /** Карточка тула закрыта (после исполнения, с длительностью). */
  onToolEnd?(ctx: PluginHookContext, call: ToolCall, result: ToolResult, durationMs: number): void;
  /** Трансформация/фильтр стримленного текста модели; строка — замена, undefined — пропустить. */
  onText?(ctx: PluginHookContext, chunk: string): string | undefined;
  /** Трансформация/фильтр стримленной меты (reasoning + вывод тулов); строка — замена, undefined — пропустить. */
  onMeta?(ctx: PluginHookContext, chunk: string): string | undefined;
  /** Вызывается один раз по завершении `run()` агента (финальный ответ, ошибка или прерывание). */
  onTurnEnd?(ctx: PluginHookContext, summary: TurnSummary): void;
  /**
   * Клик по действию в UI-блоке этого плагина (`ctx.webUi`). Обработчик
   * ограничен по времени веб-модулем; серверный блокируется на время вызова,
   * повторный клик получает `409 action_in_flight`. Ошибка не влияет на ход.
   */
  onWebAction?(ctx: PluginHookContext, req: WebActionRequest): void | Promise<void>;
  /**
   * Вызывается при выгрузке плагина (перезагрузка каталога, `/reload`) —
   * освободить ресурсы: закрыть серверы, снять таймеры.
   *
   * Без этого хука перезагрузка течёт: `examples/plugins/web-ui` поднимает
   * HTTP-сервер в `onSessionStart`, и копии накапливаются.
   */
  onUnload?(ctx?: PluginHookContext): void | Promise<void>;
}
