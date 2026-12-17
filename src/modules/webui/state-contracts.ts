// Контракты коллабораторов веб-модуля: статика и структурные подмножества
// модулей скиллов/плагинов. Живут отдельно от `WebUiState`, чтобы описание
// god-state не разрасталось чужими формами; `state.ts` реэкспортирует их,
// поэтому публичная поверхность не меняется.
import type { AppConfig } from "../../config/types";
import type { Logger } from "../../logger/app-logger";
import type { LspDiagnosis } from "../lsp/diagnose";
import type { MemoryStore } from "../memory/store";
import type { PluginLoadFailure, PluginRecord } from "../plugins/records";
import type {
  AgentPlugin,
  PluginHookContext,
  WebActionOutcome,
  WebActionRequest,
  WebUiBridgeBinder,
} from "../types";
import type { WebSessionManager } from "./state-session";

/** Статические веб-ассеты (снапшот на старт; live-перечитывание — через `assetSource`). */
export interface WebUiAssets {
  html: string;
  css: string;
  /**
   * Альтернативная тема (`/console.css`). Пустая/отсутствует — фронт работает
   * на базовом `styles.css`. Опциональна ради лёгких тестовых фикстур.
   */
  cssConsole?: string;
  /**
   * Тема «groovebox» (`/groovebox.css`) — вариация console с акцентной
   * палитрой. Опциональна по той же причине, что и `cssConsole`.
   */
  cssGroovebox?: string;
  /** Тема <Metallica> (`/metallica.css`) — альбомный скин Master of Puppets. */
  cssMetallica?: string;
  /** Тема <Omarchy> (`/omarchy.css`) — палитра из активной темы Omarchy Linux. */
  cssOmarchy?: string;
  /** Обложка-оммаж для фона темы Metallica (`/metallica-cover.svg`). */
  metallicaCover?: string;
  /** Логотип Metallica для хэдера темы (`/metallica-logo.svg`). */
  metallicaLogo?: string;
  /** Пакет дополнительных тем (`/themes.css`): neon/paper/contrast + сезоны. */
  cssThemes?: string;
  /** Пакет архетипных тем (`/archetype-themes.css`): console-геометрия, 21 тема. */
  cssArchetypeThemes?: string;
  js: string;
  /** Bootstrap темы и splash-failsafe (`/theme.js`) — вместо инлайн-<script> в HTML. */
  themeJs?: string;
  /**
   * Скрипт визарда первого запуска (`/setup.js`). Опционален, чтобы лёгкие
   * тестовые фикстуры только под чат оставались валидны.
   */
  setupJs?: string;
  /** Стриминговый Markdown-модуль (`/md.js`). */
  mdJs?: string;
  /** Вендоренный парсер streaming-markdown (`/smd.js`, ESM). */
  smdJs?: string;
  /** Вендоренный бандл highlight.js (`/hljs.js`, кладёт `window.hljs`). */
  hljsJs?: string;
  /**
   * Разделённые фронтенд-модули (`/js/*.js`, относительные импорты из `/app.js`).
   * Опциональны, чтобы лёгкие фикстуры только под чат оставались валидны.
   * Ключи — пути без ведущего слеша (`js/api.js`).
   */
  jsModules?: Record<string, string>;
}

/**
 * Структурные подмножества модулей скиллов/плагинов для REST настроек.
 * Сужение даёт реальным модулям удовлетворять их неявно, а тестам — стабить
 * без кастов (`SkillsModule`/`PluginManager` структурно совместимы).
 */
/** Скилл для REST настроек (имя, описание, путь, вид источника). */
export interface WebSkillInfo {
  name: string;
  /** `"builtin"` — из поставки (бейдж в панели); иначе внешний (`global`/`project`). */
  kind?: "builtin" | "global" | "project";
  description?: string;
  sourcePath?: string;
}

/** Узкий вид загруженного скила для SSE-индикатора (имя + источник). */
export interface WebLoadedSkill {
  name: string;
  kind: "builtin" | "global" | "project";
}

/** Подмножество модуля скиллов для страницы настроек. */
export interface WebSkillsModule {
  getAvailable(): WebSkillInfo[];
  getLoaded(): WebSkillInfo[];
  onChange?(cb: (loaded: WebLoadedSkill[]) => void): () => void;
  /** Изменения во всех сессиях с sessionId (по-сессионный SSE). */
  onSessionChange?(cb: (ref: { sessionId: string; loaded: WebLoadedSkill[] }) => void): () => void;
  /** Загруженные скиллы сессии (REST `?sessionId=`) и снятие форка при удалении. */
  getSessionLoaded?(sessionId: string): WebLoadedSkill[];
  dropSession?(sessionId: string): void;
  reloadSources?(): { added: number; removed: number };
  setSkillLoaded?(sessionId: string | null, name: string, enabled: boolean): { ok: boolean; error?: string };
}

/**
 * Подмножество менеджера плагинов для REST и вкладки Plugins.
 *
 * Раньше здесь жил свой бедный `WebPluginInfo` (имя/версия/источник), а ответ
 * собирался полями вручную — из-за чего `enabled` был захардкожен в `true`.
 * Теперь вид приходит один, из ядра: `PluginManager` удовлетворяет роли
 * структурно, дублировать типы не нужно.
 */
export interface WebPluginManager {
  getRecords(): PluginRecord[];
  getFailures(): PluginLoadFailure[];
  /** Живой тумблер; false — плагина нет (в ответе уже будет 404). */
  setEnabled(name: string, on: boolean): boolean;
  /** Перечитать каталоги с диска (выгрузка + сброс кэша модулей + чтение). */
  reload(): { unloaded: number; loaded: number; failed: number; staleTs: number };
  /**
   * Инстанс плагина для настроек (`GET/PUT /api/plugins/:name/settings`).
   * Опционален, чтобы старые стабы жили без него: без него точки настроек
   * отвечают `503 plugins_unavailable`.
   */
  getPlugin?(name: string): AgentPlugin | null;
  /**
   * Сбросить кэш эффективных настроек после PUT. Опционален для старых стабов;
   * без него менеджер может отдать устаревшие значения в хуки плагинов.
   */
  invalidateSettings?(name?: string): void;
  /** UI-мост блоков (`ctx.webUi`); без него плагины не рисуют блоки. */
  setWebUiBridge?(bridge: WebUiBridgeBinder | null): void;
  /** Вызов `onWebAction` у плагина-владельца блока. */
  runOnWebAction?(
    ctx: PluginHookContext,
    pluginName: string,
    req: WebActionRequest,
  ): Promise<WebActionOutcome>;
}

/** Минимальный вид тула для панели Tools (реестр ядра удовлетворяет структурно). */
export interface WebToolInfo {
  name: string;
  description: string;
  tags?: string[];
  alwaysOn?: boolean;
}

/** Тул в ответе `/api/tools`: базовое состояние + ручной override. */
export interface WebToolView extends WebToolInfo {
  enabled: boolean;
  override: "on" | "off" | null;
}

/** Ручные переопределения видимости тулов для одной сессии. */
export interface ToolOverrideSet {
  enabled: string[];
  disabled: string[];
}

/**
 * Итог мягкого reload источников: какие `AGENTS.md` перечитаны и сколько
 * блоков инструкций пришло на замену. Плагины/скиллы отчитываются отдельно.
 */
export interface WebReloadReport {
  files: string[];
  instructions: number;
}

/**
 * Коллабораторы bootstrap для REST конфига/сессий/моделей. Вяжет `module.ts`;
 * опциональны, чтобы тесты гоняли точки изолированно (отсутствующий даёт 503,
 * никогда — краш).
 *
 * Вынесено из `WebUiState` отдельным расширяемым контрактом: god-state описывает
 * собственное состояние, а проводка зависимостей — здесь.
 */
export interface WebUiWiring {
  config?: AppConfig;
  /** Логгер для ошибок чтения/настроек, у которых нет активной сессии. */
  logger?: Logger;
  sessionManager?: WebSessionManager;
  /**
   * Execution-модуль для привязки плана к сессии: смена/создание сессии
   * переключает трекер (`switchSession`), удаление — чистит слот
   * (`forgetSession`). Узкий Pick, чтобы тесты стабились без модуля.
   */
  execModule?: {
    switchSession(id: string | null): void;
    forgetSession(id: string): void;
  };
  saveConfig?: (config: AppConfig, key?: string) => void;
  reconfigure?: (config: AppConfig) => void | Promise<void>;
  knownModels?: () => string[];
  /** Активный провайдер: список + `loading`/`error` (честные состояния UI). */
  knownModelsState?: () => { models: string[]; loading: boolean; error?: boolean };
  /** Повторить загрузку списка активного провайдера (кнопка «повторить»). */
  knownModelsRefresh?: () => Promise<void>;
  /** Стратегия reasoning и возможности активного эндпоинта (честность UI). */
  providerReasoning?: () => {
    strategy?: string;
    levels?: string[] | null; defaultLevel?: string;
    reasoningOff?: boolean; reachable?: boolean;
    /** Холодная модель не отдала /props — есть смысл повторить пробу. */
    needsReprobe?: boolean;
    vision?: boolean;
    video?: boolean;
    audio?: boolean;
    pdf?: boolean;
    tools?: boolean;
  };
  /**
   * Повторить capability-пробу холодной модели. Возвращает true, если уровень
   * рассуждений наконец получен и живой снимок обновлён.
   */
  refreshProviderCapabilities?: () => Promise<boolean>;
  /** Доступен ли активный эндпоинт по последней probe (для честного reasoning view). */
  providerReachable?: () => boolean | undefined;
  /**
   * Модели именованной записи провайдера (`GET /api/models?provider=`).
   * Первый запрос к незакешированной записи отвечает `loading: true` и
   * запускает фоновый `listModels()`; клиент перезапрашивает.
   */
  knownModelsFor?: (name: string) => { models: string[]; loading: boolean };
  /**
   * Перечитывает статические веб-ассеты с диска на запрос. Вяжет `module.ts`,
   * чтобы правки `assets/*` подхватывались без рестарта `mma web`; тесты могут
   * не ставить и полагаться на фиксированный снапшот из `startServer`.
   * Фактически отдаёт кешированный снапшот — см. `createAssetSource` (INV-W1).
   */
  assetSource?: () => WebUiAssets;
  /**
   * ETag снапшота ассетов для `If-None-Match` (INV-W1): повторная загрузка
   * страницы отдаёт `304` без тела. `undefined` — без ETag.
   */
  assetEtag?: () => string | undefined;
  /** Рабочий каталог агента (`-d`) для секции «окружение» сайдбара и `/status`. */
  workspace?: string;
  /** Каталог всех тулов ядра для панели Tools (без сессионного фильтра). */
  toolCatalog?: () => WebToolInfo[];
  /** Загруженные источники AGENTS.md (проект + глобальный) или `disabled` через `--no-agents-md`. */
  agentsMd?: { files: string[]; disabled: boolean };
  /**
   * Мягкий reload источников (`/reload`): перечитать конфиг и `AGENTS.md` с
   * диска, не гася процесс. Вяжет CLI (`runWeb`); `undefined` — режим не умеет
   * (например, daemon-адаптер без локального рантайма).
   */
  reload?: () => Promise<WebReloadReport>;
  /** Статистика карты проекта (`null`, пока обход индекса не кончился). */
  projectMapStats?: () => { files: number; symbols: number; tokens: number } | null;
  /**
   * Установка доступного апдейта по кнопке в web (`POST /api/update`).
   * `undefined` — апдейтер в этом режиме не собран (dev или выключен).
   */
  updaterInstall?: () => Promise<{ success: boolean; installed?: string; error?: string }>;
  /** Ручной пересбор индекса карты проекта (`POST /api/index`). */
  refreshIndex?: () => Promise<void>;
  /** Диагностика LSP по требованию (вкладка LSP, `POST /api/lsp/doctor`). */
  lspDiagnose?: () => Promise<LspDiagnosis>;
  /** Структурная диагностика одного файла (`POST /api/lsp/check`); null — модуль не умеет. */
  lspCheckFile?: (relPath: string) => Promise<{
    ok: boolean;
    path: string;
    diagnostics: unknown[];
    truncated?: boolean;
    ms?: number;
    error?: string;
  } | null>;
  /** Диагностика изменённых файлов (`POST /api/lsp/check-changed`). */
  lspCheckChanged?: () => Promise<{
    ok: boolean;
    error?: string;
    files: unknown[];
    truncated?: boolean;
    ms?: number;
  } | null>;
  /** Последний результат диагностики LSP (кэш; `GET /api/lsp/doctor`). */
  lspDoctor?: LspDiagnosis;
  /** LSP-проба идёт прямо сейчас (single-flight). */
  lspProbing?: boolean;
  /** Живой тумблер глобального LSP (`config.lsp.enabled`) для `/api/config`. */
  lspSetEnabled?: (enabled: boolean) => void;
  /** Живой тумблер офлайн-режима (`config.lsp.offline`) для `/api/config`. */
  lspSetOffline?: (offline: boolean) => void;
  /** Текущие флаги LSP-модуля (ответ `GET /api/lsp/doctor`). */
  lspFlags?: () => { enabled: boolean; offline: boolean };
  /**
   * Глобальный стор памяти, общий с агентом (владелец — `bootstrap`).
   * Вяжет `module.ts`; опционален, чтобы тесты гоняли диспатч команд без
   * файловой системы — тогда `/memory` отвечает "unavailable".
   */
  memory?: MemoryStore;
  /**
   * Реестр скиллов из bootstrap (`BootstrapResult.skillsModule`) для страницы
   * настроек "Skills". Отсутствует → `GET /api/skills` отвечает 503.
   */
  skills?: WebSkillsModule;
  /**
   * Менеджер плагинов из bootstrap (`BootstrapResult.pluginManager`) для
   * страницы "Plugins · MCP". Отсутствует → `GET /api/plugins` отвечает 503.
   * MCP-серверы читаются из `config.mcpServers`.
   */
  plugins?: WebPluginManager;
}
