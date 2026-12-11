// Общее мутабельное состояние модуля `mma web`: сервер, SSE-клиенты, busy-слот,
// коллабораторы bootstrap. Транспортно-ориентировано: меты сессий, планов и
// истории здесь нет. Контракты коллабораторов и SSE вынесены в `state-*` и
// реэкспортированы ниже — внешние импорты не меняются.
import type { Server, ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import type { Host } from "../../core/host";
import type { WebDaemonHost } from "./daemon-contracts";
import type { UsageSnapshot } from "../../core/host-state";
import { RunPool } from "../../runtime/run-pool/run-pool";
import type { SetupDisplay } from "../setup/answers";
import { SubagentRunStore } from "./session/subagent-runs";
import { MAX_BODY_BYTES } from "./limits";
import { readEnv } from "../../config/env";
import type { ToolOverrideSet, WebUiWiring } from "./state-contracts";
import type { UiBlock } from "../types";
import { needsAuthToken } from "./auth";

export type { QueuedMessage, WebSessionManager } from "./state-session";
export type {
  ToolOverrideSet,
  WebPluginManager,
  WebReloadReport,
  WebSkillInfo,
  WebSkillsModule,
  WebToolInfo,
  WebToolView,
  WebUiAssets,
  WebUiWiring,
} from "./state-contracts";
export { broadcast } from "./state-sse";
export type { SseEvent, SseTransport } from "./state-sse";

/**
 * Метрики usage последнего хода — определены в `core/host-state` вместе с
 * остальной проекцией снапшота (её читает и `mma serve`), здесь реэкспорт.
 */
export type { UsageSnapshot } from "../../core/host-state";

/** Состояние веб-модуля: сервер, клиенты, мост хоста, коллабораторы REST. */
export interface WebUiState extends WebUiWiring {
  server: Server | null;
  starting: Promise<string> | null;
  url: string;
  host: string;
  token: string | null;
  clients: Set<ServerResponse>;
  bridge: Host | null;
  /** Режим `mma web --daemon`: браузерный API проксируется в демон. */
  daemon?: WebDaemonHost;
  /**
   * Агрегат занятости: true, пока бежит ХОТЬ ОДИН ход (владелец — пул).
   * Per-session busy — в пуле (`pool.isBusy`), бейджи вкладок — из
   * `sessionStatus().runningSessionIds`.
   */
  busy: boolean;
  /**
   * Реально ли выполняется ход агента. Отдельно от {@link busy}, чтобы резерв
   * сервера (до вызова `submit`) НЕ триггерил `isBusy()`-гард `WebHost.submit`.
   */
  agentRunning: boolean;
  /**
   * Per-session пул прогонов: очереди, busy-слоты, кеш раннеров.
   * Настоящий параллелизм — слоты разных сессий бегут одновременно;
   * в пределах сессии — single-flight + FIFO (как раньше глобально).
   */
  pool: RunPool;
  /**
   * Сквозной счётчик завершённых ходов (инкремент — форвардерный `onTurnEnd`).
   * Едет в SSE `turn_end` как `turnSeq`, чтобы Trace привязывал строки к ходу.
   */
  turnSeq: number;
  /** Троттл POST — по сессии (параллельные вкладки не блокируют друг друга). */
  lastPostTs: Map<string, number>;
  minPostIntervalMs: number;
  historyTail: number;
  /** Транспортный кап тела POST; переопределяется в тестах ради 413. */
  maxBodyBytes: number;
  /** Кап SSE-клиентов (env `MMA_WEBUI_MAX_CLIENTS`, дефолт 5); per-state ради тестов. */
  maxClients: number;
  /** Метрики usage последнего завершённого хода (см. {@link UsageSnapshot}). */
  usage?: UsageSnapshot;
  /**
   * Метрики usage по сессиям: последний завершённый ход КАЖДОЙ сессии.
   * Сайдбар показывает метрики серверно-активной сессии (а не глобальный
   * last-turn, одинаковый во всех вкладках). Пишет run-agent по владельцу
   * хода; чистится вместе с удалением сессии.
   */
  sessionUsage: Record<string, UsageSnapshot>;
  /**
   * Id сессии-владельца текущего/последнего хода. Штампуется на каждое
   * SSE-событие, чтобы браузер клал стрим во вкладку исходной сессии,
   * а не в случайно активную.
   */
  activeSessionId?: string;
  /**
   * Монотонный счётчик изменений файлов workspace (инкремент — колбэк вотчера
   * индексатора). Едет в снапшот как `filesRevision`; клиент вкладки Files
   * перечитывает раскрытые папки при росте (фолбэк к SSE `files`).
   */
  filesRevision: number;
  /**
   * Доступный апдейт: текущая и свежая версии. Живёт в снапшоте (а не только в
   * SSE `update`), чтобы чип в футере пережил реконнект и был виден вновь
   * открытой вкладке. `undefined` — апдейта нет либо он уже поставлен.
   */
  updateAvailable?: { current: string; latest: string };
  /**
   * Висящие интерактивные вопросы (`question`/`approve`) по id SSE-`question`.
   * Веб-`PromptIO` регистрирует здесь резолвер, `POST /api/answer` его закрывает;
   * `cancelPendingQuestions` дренирует мапу на interrupt/shutdown.
   */
  pendingQuestions: Map<string, import("./session/prompt-io").PendingQuestion>;
  /**
   * Ручные per-session on/off тулов (панель Tools). Живут в процессе: после
   * перезапуска сбрасываются к базовому tag-набору.
   */
  toolOverrides: Map<string, ToolOverrideSet>;
  /**
   * True для virgin-конфига (`runWeb` вычислил `virgin`): сначала браузерный
   * визард, потом чат. Принуждается сервером — `/api/message` и `/api/command`
   * отвечают 409, пока `POST /api/setup` не снимет.
   */
  setupRequired: boolean;
  /** Статика визарда (языки/провайдеры/дефолты) для `GET /api/setup`. */
  setup?: SetupDisplay;
  /**
   * Прогоны субагентов в памяти процесса: ход дочернего агента для вкладки
   * «субагент» (`GET /api/sessions/:id/subagents`). События — SSE `subagent`;
   * раннеры ставят `ToolContext.subagentRuns` на время хода.
   */
  subagentRuns: SubagentRunStore;
  /**
   * Серверный кеш git-снимка (чипы + вкладка Changes): `buildHostState`
   * синхронный, поэтому здесь живёт последний снимок, а пересборку ведёт
   * TTL/single-flight из `git/snapshot-cache`. Поллинга нет.
   */
  gitCache?: import("./git/snapshot-cache").GitCacheState;
  /**
   * Одноразовые разрешения на пишущие git-действия вкладки Changes
   * (`POST /api/git/approve`): живут в процессе, TTL — `actions-core`.
   */
  gitApprovals: Map<string, import("./git/actions-core").GitApproval>;
  /** Идёт исполнение git-action: второй запрос получает 409, а не гонку. */
  gitActionInFlight: boolean;
  /**
   * Живые UI-блоки плагинов по id — адресат `onWebAction` и `update/remove`.
   * Журнал (`session.jsonl`) — источник истины после reload; эта мапа нужна,
   * чтобы сервер знал владельца блока и не доверял клиенту.
   */
  uiBlocks: Map<string, UiBlock>;
  /** Одно действие на блок в полёте: повторный клик получает 409. */
  uiActionsInFlight: Set<string>;
}

/**
 * Роли `WebUiState`: доменные модули принимают узкий срез, который реально
 * используют, а не весь god-object. Композиция живёт в `WebUiState`; транспорт
 * и оркестратор (`server.ts`/`util.ts`/`module.ts`) по-прежнему видят её целиком.
 * `SseTransport` — в `state-sse.ts` (там же `broadcast`), реэкспорт выше.
 */

/** Роль: HTTP-транспорт (хост/токен/капы/хвост истории/куки). */
export type HttpTransport = Pick<
  WebUiState,
  | "server"
  | "starting"
  | "url"
  | "host"
  | "token"
  | "maxClients"
  | "maxBodyBytes"
  | "lastPostTs"
  | "minPostIntervalMs"
  | "historyTail"
>;

/** Роль: рантайм хода (busy-флаги, пул, вопросы, мост хоста). */
export type RuntimeState = Pick<
  WebUiState,
  "busy" | "agentRunning" | "pool" | "bridge" | "turnSeq" | "pendingQuestions"
>;

/** Роль: сессии (менеджер, план-трекер, usage). */
export type SessionStore = Pick<
  WebUiState,
  | "sessionManager"
  | "execModule"
  | "sessionUsage"
  | "usage"
  | "activeSessionId"
  | "subagentRuns"
  | "logger"
>;

/** Роль: конфиг (живой объект, запись, reconfigure, список моделей, доступность). */
export type ConfigStore = Pick<
  WebUiState,
  | "config"
  | "saveConfig"
  | "reconfigure"
  | "knownModels"
  | "knownModelsState"
  | "knownModelsRefresh"
  | "knownModelsFor"
  | "providerReachable"
  | "providerReasoning"
  | "refreshProviderCapabilities"
>;

/** Роль: рабочее окружение и настройки (workspace, память, скиллы, плагины, LSP, setup). */
export type WorkspaceStore = Pick<
  WebUiState,
  | "workspace"
  | "agentsMd"
  | "projectMapStats"
  | "refreshIndex"
  | "lspDiagnose"
  | "lspCheckFile"
  | "lspCheckChanged"
  | "lspDoctor"
  | "lspProbing"
  | "lspSetEnabled"
  | "lspSetOffline"
  | "lspFlags"
  | "memory"
  | "skills"
  | "plugins"
  | "setup"
  | "setupRequired"
>;

/** Роль: панель Tools (сессионные on/off + каталог тулов). */
export type ToolStore = Pick<WebUiState, "toolOverrides" | "toolCatalog">;

/**
 * Случайный веб-токен (256 бит, base64url). Генерируется только для
 * non-loopback бинда или явного `--token`/env; loopback-запуск токена не
 * требует (защита — Host allowlist, same-origin, отсутствие CORS).
 */
export function generateWebToken(): string {
  return randomBytes(32).toString("base64url");
}

/** Только положительный int; мусор даёт фолбэк 5. */
export function parseMaxClients(raw: string | undefined): number {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : 5;
}

/**
 * Догенерирует токен, если после выбора хоста он нужен, но не задан. Вызывается
 * при старте UI/адаптера: `deps.host` может отличаться от env-дефолта.
 */
export function ensureWebToken(s: Pick<WebUiState, "host" | "token">): void {
  if (s.token === "auto" || (!s.token && needsAuthToken(s.host))) s.token = generateWebToken();
}

/**
 * Свежее состояние с env-дефолтами (хост, токен, капы).
 *
 * Токен: `WEBUI_TOKEN=auto` генерирует случайный и печатается в терминале
 * (даже на loopback); явный `WEBUI_TOKEN` берётся как есть; иначе токен нужен
 * только для non-loopback бинда. Loopback без токена — чистый URL без входа.
 */
export function createWebUiState(): WebUiState {
  const host = readEnv("WEBUI_HOST") || "127.0.0.1";
  const requested = readEnv("WEBUI_TOKEN") || null;
  const explicitToken = requested && requested !== "auto" ? requested : null;
  const token = explicitToken ?? (requested === "auto" || needsAuthToken(host) ? generateWebToken() : null);
  return {
    server: null,
    starting: null,
    url: "",
    host,
    token,
    clients: new Set(),
    bridge: null,
    busy: false,
    agentRunning: false,
    pool: new RunPool(),
    turnSeq: 0,
    lastPostTs: new Map<string, number>(),
    minPostIntervalMs: 500,
    historyTail: 200,
    maxBodyBytes: MAX_BODY_BYTES,
    maxClients: parseMaxClients(readEnv("WEBUI_MAX_CLIENTS")),
    pendingQuestions: new Map(),
    toolOverrides: new Map(),
    setupRequired: false,
    sessionUsage: {},
    subagentRuns: new SubagentRunStore(),
    filesRevision: 0,
    gitApprovals: new Map(),
    gitActionInFlight: false,
    uiBlocks: new Map(),
    uiActionsInFlight: new Set(),
  };
}

export { activeUsage } from "./session/usage-cache";
