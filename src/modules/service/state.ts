/**
 * Состояние рантайма Agent Service API.
 *
 * Единица изоляции — процесс (silo, спека §10.1): один тенант = один процесс,
 * свой `MMA_CONFIG_DIR`/workspace. Состояние держит per-session пул прогонов
 * (`RunPool`), реестр задач, буфер envelope'ов и подключённых SSE-клиентов.
 */
import type { Server } from "node:http";
import type { Agent } from "../../core/api";
import type { SessionRunner } from "../../core/bootstrap/session-runner";
import type { AppConfig } from "../../config/types";
import { readEnv } from "../../config/env";
import type { SessionManager } from "../session/manager";
import type { MemoryStore } from "../memory/store";
import type { SkillsModule } from "../skills/module";
import type { IndexerModule } from "../indexer/module";
import type { LspModule } from "../lsp/module";
import type { PluginManager } from "../plugins/manager";
import type { UpdaterModule } from "../updater/module";
import type { ExecutionModule } from "../execution/module";
import type { Logger } from "../../logger/app-logger";
import { RunPool } from "../../runtime/run-pool/run-pool";
import { makeModelCache, type ModelCache } from "../../runtime/model-cache";
import { SubagentRunStore } from "../../runtime/subagent-runs";
import { TaskRegistry, type TenantContext } from "./runtime/task-registry";
import { EnvelopeLog } from "./runtime/envelope";

export type { TenantContext } from "./runtime/task-registry";

/** Входы старта сервиса (подмножество bootstrap-выходов; без UI-полей). */
export interface ServiceDeps {
  agent: Agent;
  config: AppConfig;
  sessionManager?: SessionManager;
  execModule?: ExecutionModule;
  /** Долговременная память (панель Memory в daemon-web). */
  memory?: MemoryStore;
  /** Скиллы (панель Skills). */
  skills?: SkillsModule;
  /** Карта проекта (кнопка Index). */
  indexer?: IndexerModule;
  /** LSP-панель. */
  lsp?: LspModule;
  /** Плагины (панель Plugins). */
  plugins?: PluginManager;
  /** Самообновление (панель update). */
  updater?: UpdaterModule;
  configDir?: string;
  baseDir?: string;
  /** Фабрика per-session раннеров из bootstrap (параллелизм слотов). */
  spawnRunner?: (sessionId: string) => SessionRunner;
  /** Оверрайд бинда (иначе env `MMA_SERVICE_HOST`, затем `service.host`). */
  host?: string;
  /** Оверрайд порта (иначе env `MMA_SERVICE_PORT`, затем `service.port`). */
  port?: number;
  /** Хук персиста конфига (CLI подключает `persistConfigChange`). */
  saveConfig?: (config: AppConfig, key?: string) => void;
  /** Хук пересборки живого агента после записи ключа. */
  reconfigure?: (config: AppConfig) => void | Promise<void>;
  /**
   * Мягкий reload источников (`/reload`): перечитать конфиг и `AGENTS.md` с
   * диска, не гася процесс. Вяжет CLI; `undefined` — только плагины/скиллы.
   */
  reloadSources?: () => Promise<import("../../core/api").ReloadSourcesResult>;
  /** Оверрайд bearer-токена (иначе env `MMA_SERVICE_TOKEN`, затем `service.token`). */
  token?: string;
  /**
   * Оверрайд HMAC-секрета principal-токенов (иначе env
   * `MMA_SERVICE_PRINCIPAL_SECRET`). Секрет живёт только в env; деп-шов нужен
   * тестам и встраиванию.
   */
  principalSecret?: string;
  /** Тестовый шов: fetch для webhook-доставки (дефолт — глобальный `fetch`). */
  webhookFetch?: typeof fetch;
  /** Тестовый шов: readiness-проба провайдера (дефолт — `preflightFromConfig`). */
  preflight?: () => Promise<{ ok: boolean; reason: string }>;
  /** Логгер процесса: сигналы вне хода пишутся в `app.jsonl` (INV-15). */
  logger?: Pick<Logger, "logSilent">;
  /** Интервал SSE keep-alive `: ping` (мс); тестовый оверрайд. */
  keepaliveMs?: number;
  /** Кап конкурентных SSE-клиентов (дефолт 32); тестовый оверрайд. */
  maxSseClients?: number;
  /** Idle-таймаут SSE без событий (дефолт 120 000 мс); тестовый оверрайд. */
  sseIdleMs?: number;
  /** TTL висящего вопроса (дефолт 30 мин); тестовый оверрайд. */
  questionTtlMs?: number;
  /** Кап висящих вопросов (дефолт 100); тестовый оверрайд. */
  maxPendingQuestions?: number;
  /** Интервал prune реестра задач (дефолт 60 000 мс); тестовый оверрайд. */
  pruneIntervalMs?: number;
}

/** Подключённый SSE-клиент одной сессии. */
export interface ServiceClient {
  sessionId: string;
  lastEventId: number;
  /** Когда клиенту последний раз уходили данные (событие или ping). */
  lastEventAt: number;
  send: (frame: string) => void;
}

/** Полное состояние рантайма сервиса. */
export interface AgentServiceState {
  deps: ServiceDeps;
  config: AppConfig;
  pool: RunPool;
  /** Кеш моделей активного провайдера (host wire `/v1/host/models`). */
  models: ModelCache;
  tasks: TaskRegistry;
  envelopes: EnvelopeLog;
  busy: boolean;
  agentRunning: boolean;
  turnSeq: number;
  clients: Set<ServiceClient>;
  pendingQuestions: Map<
    string,
    {
      resolve: (value: unknown) => void;
      sessionId?: string;
      taskId?: string;
      /** Таймер TTL висящего вопроса (unref); снимается при резолве. */
      timer?: ReturnType<typeof setTimeout>;
    }
  >;
  /** Периодический prune реестра задач (retention/idempotency TTL). */
  pruneTimer?: ReturnType<typeof setInterval>;
  /** Кэш readiness-пробы: живой LLM-запрос не на каждый `/v1/ready`. */
  readyCache?: { at: number; result: { ok: boolean; reason: string } };
  /** Rate-limit `/v1/ready` по адресу клиента (6/мин). */
  readyRate: Map<string, { count: number; resetAt: number }>;
  /** Кап конкурентных SSE-подписок (тестовый оверрайд — `deps.maxSseClients`). */
  maxSseClients: number;
  /** Idle-таймаут SSE без событий (мс). */
  sseIdleMs: number;
  /** TTL висящего вопроса (мс). */
  questionTtlMs: number;
  /** Кап висящих вопросов на процесс. */
  maxPendingQuestions: number;
  server?: Server;
  starting?: Promise<string>;
  host: string;
  port: number;
  token?: string;
  /**
   * HMAC-секрет principal-токенов control plane (только env/деп-шов).
   * `undefined` при включённом `service.authz.enforce` — отказ старта.
   */
  principalSecret?: string;
  /** Доступный апдейт; заполняет `publishUpdateNotice` апдейтера. */
  updateAvailable?: { current: string; latest: string };
  /**
   * Тенант процесса (silo): авторитетный источник для authz. Заголовок
   * `X-Mma-Tenant` только сверяется с ним (см. `tenantOk` в server).
   */
  tenant: TenantContext;
  /** Интервал SSE keep-alive (мс). */
  keepaliveMs: number;
  /** Прогоны субагентов: снимки и живые события (split W10). */
  subagentRuns: SubagentRunStore;
  /** Кэш последней диагностики LSP (split W11, панель LSP). */
  lspDoctor?: unknown;
  /** Идёт диагностика LSP (single-flight). */
  lspProbing: boolean;
  /** Таймеры окна переподключения отвязанных interactive-ходов (split W13). */
  detachedTimers: Map<string, ReturnType<typeof setTimeout>>;
  startedAt: number;
}

/** Парсит целочисленный env; нечисловое/пустое → undefined (не маскируем под дефолт). */
function parseEnvInt(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isInteger(n) ? n : undefined;
}

/**
 * Тенант процесса: env `MMA_SERVICE_TENANT` перекрывает `service.tenant`.
 * Не задан — пустой контекст (один безымянный тенант на процесс).
 */
function processTenant(sg: AppConfig["service"]): TenantContext {
  const tenantId = readEnv("SERVICE_TENANT")?.trim() || sg.tenant;
  return tenantId ? { tenantId } : {};
}

/** Интервал фонового prune реестра задач. */
const PRUNE_INTERVAL_MS = 60_000;

/** Создаёт состояние сервиса и привязывает фабрику раннеров, если дана. */
export function createServiceState(deps: ServiceDeps): AgentServiceState {
  const sg = deps.config.service;
  const pool = new RunPool(undefined, sg.maxQueueLength);
  if (deps.spawnRunner) pool.setFactory(deps.spawnRunner);
  const models = makeModelCache(deps.agent, deps.config, deps.logger);
  // Best-effort прогрев: офлайн-провайдер оставит пустой список, не роняя старт.
  void models.refresh();
  const state: AgentServiceState = {
    deps,
    config: deps.config,
    pool,
    models,
    tasks: new TaskRegistry({
      retentionDays: sg.resultRetentionDays,
      idempotencyTtlHours: sg.idempotencyTtlHours,
    }),
    envelopes: new EnvelopeLog(),
    busy: false,
    agentRunning: false,
    turnSeq: 0,
    clients: new Set(),
    pendingQuestions: new Map(),
    subagentRuns: new SubagentRunStore(),
    lspProbing: false,
    detachedTimers: new Map(),
    readyRate: new Map(),
    maxSseClients: deps.maxSseClients ?? 32,
    sseIdleMs: deps.sseIdleMs ?? 120_000,
    questionTtlMs: deps.questionTtlMs ?? 30 * 60_000,
    maxPendingQuestions: deps.maxPendingQuestions ?? 100,
    host: deps.host ?? readEnv("SERVICE_HOST") ?? sg.host,
    port: deps.port ?? parseEnvInt(readEnv("SERVICE_PORT")) ?? sg.port,
    token: deps.token ?? readEnv("SERVICE_TOKEN") ?? sg.token,
    principalSecret:
      deps.principalSecret ?? (readEnv("SERVICE_PRINCIPAL_SECRET")?.trim() || undefined),
    tenant: processTenant(sg),
    keepaliveMs: deps.keepaliveMs ?? 20_000,
    startedAt: Date.now(),
  };
  const pruneTimer = setInterval(
    () => state.tasks.prune(),
    deps.pruneIntervalMs ?? PRUNE_INTERVAL_MS,
  );
  (pruneTimer as { unref?: () => void }).unref?.();
  state.pruneTimer = pruneTimer;
  return state;
}
