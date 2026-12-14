// Диспетчер хуков плагинов: рассылка + изоляция ошибок.
//
// Отделён от `PluginManager` (реестр), потому что менеджер и так держит
// дедуп/вкл-выкл/записи, а хуков — пятнадцать. Активные плагины и host-мост
// приходят провайдерами, поэтому менеджер может менять набор в рантайме, не
// пересоздавая диспетчер.
import type {
  AgentPlugin,
  HostBridge,
  PluginHookContext,
  PluginSettingsAccess,
  TurnSummary,
  WebActionOutcome,
  WebActionRequest,
  WebUiBridge,
  WebUiBridgeBinder,
} from "../types";
import type { ToolCall, ToolResult } from "../../tools/types";
import type { AgentPhase, LLMResponse } from "../../core/types";
import type { PluginLog } from "./log";
import { withScheduler, type SchedulerProvider } from "./dispatch-scheduler";
import { runBeforeFinal } from "./dispatch-final";

/** Откуда диспетчер берёт текущий активный набор. */
export type PluginsProvider = () => AgentPlugin[];

/**
 * UI-мост процесса: в `mma web` он один, а менеджеров плагинов несколько
 * (главный + раннер-клоны). Храним на `globalThis` под стабильным символом,
 * чтобы клон/дубль модуля всё равно видел мост. Привязка идёт к сессии хука,
 * поэтому чужих вкладок не затрагивает.
 */
const WEBUI_BRIDGE_KEY = Symbol.for("mma.webui.bridge");
type BridgeBox = { [WEBUI_BRIDGE_KEY]?: WebUiBridgeBinder | null };
const bridgeBox = (): BridgeBox => globalThis as unknown as BridgeBox;

/** UI-мост для хуков, которые `ToolExecutor` исполняет напрямую. */
export function bindWebUiForHook(
  ctx: {
    sessionId?: string;
    sessionManager?: { getActiveMeta?: () => { id?: string } | null };
  },
  pluginName: string,
): WebUiBridge | undefined {
  const binder = bridgeBox()[WEBUI_BRIDGE_KEY];
  const sessionId = ctx.sessionId ?? ctx.sessionManager?.getActiveMeta?.()?.id;
  if (!binder || !sessionId) return undefined;
  return binder.bind(pluginName, sessionId);
}

/** Откуда диспетчер берёт доступ к эффективным настройкам плагинов. */
export type PluginSettingsProvider = () => PluginSettingsAccess;

/**
 * Гоняет (возможно асинхронный) хук плагина с изоляцией ошибок. Синхронные
 * броски и асинхронные реджекты логгируются и глотаются — один битый плагин
 * не должен ронять агента и остальные плагины.
 */
function safeInvoke(
  log: PluginLog,
  plugin: AgentPlugin,
  hookName: string,
  fn: () => unknown,
): unknown {
  try {
    const out = fn();
    if (out instanceof Promise) {
      // Промис реджектится УЖЕ ПОСЛЕ выхода из этого try/catch — вешаем catch
      // сразу, иначе изоляцию ломает необработанный unhandledRejection.
      out.catch((e: unknown) => {
        log.diagnostic("warn", `plugin "${plugin.name}" ${hookName} rejected`, {
          error: String(e),
        });
      });
      return undefined;
    }
    return out;
  } catch (e) {
    log.diagnostic("warn", `plugin "${plugin.name}" ${hookName} threw`, {
      error: String(e),
    });
    return undefined;
  }
}

/** Рассылает хуки активных плагинов. Создаётся один раз на `PluginManager`. */
export class PluginDispatcher {
  constructor(
    private readonly active: PluginsProvider,
    private readonly log: PluginLog,
    private bridgeHost: HostBridge | null = null,
    private readonly settingsProvider?: PluginSettingsProvider,
    private bridgeWebUi: WebUiBridgeBinder | null = null,
    public schedulerProvider?: SchedulerProvider,
  ) {}

  /** REPL регистрирует мост один раз (см. `PluginManager.setHostBridge`). */
  setHostBridge(bridge: HostBridge | null): void {
    this.bridgeHost = bridge;
  }

  /** Веб-модуль регистрирует UI-мост (см. `PluginManager.setWebUiBridge`). */
  setWebUiBridge(bridge: WebUiBridgeBinder | null): void {
    this.bridgeWebUi = bridge;
    bridgeBox()[WEBUI_BRIDGE_KEY] = bridge;
  }

  /** Текущий UI-мост (раннер-клоны наследуют его от главного менеджера). */
  getWebUiBridge(): WebUiBridgeBinder | null {
    return this.bridgeWebUi;
  }

  /**
   * Подмешивает host-мост, UI-мост и доступ к настройкам (значение вызывающего
   * побеждает). Контекст копируется: мутации плагина не видны вызывающему.
   * UI-мост привязывается к имени плагина и сессии хука, чтобы `emit` не
   * требовал служебных полей от самого плагина.
   */
  private withExtras<T extends object>(ctx: T, plugin?: string): T {
    if (!ctx || typeof ctx !== "object") return ctx;
    const raw = ctx as Record<string, unknown>;
    let out = ctx;
    if (this.bridgeHost && raw.hostBridge === undefined) {
      out = { ...(out as object), hostBridge: this.bridgeHost } as T;
    }
    const binder = this.bridgeWebUi ?? bridgeBox()[WEBUI_BRIDGE_KEY];
    if (binder && plugin && raw.webUi === undefined) {
      const sm = raw.sessionManager as
        | { id?: unknown; getActive?: () => string | null }
        | undefined;
      const sessionId =
        typeof sm?.id === "string"
          ? sm.id
          : typeof sm?.getActive === "function"
            ? sm.getActive() ?? undefined
            : undefined;
      // Без явной сессии не подмешиваем: иначе блок ушёл бы не в ту вкладку.
      if (sessionId) out = { ...(out as object), webUi: binder.bind(plugin, sessionId) } as T;
    }
    if (this.settingsProvider && raw.settings === undefined) {
      out = { ...(out as object), settings: this.settingsProvider() } as T;
    }
    return withScheduler(out, raw, plugin, this.schedulerProvider);
  }

  /**
   * Рассылка простого хука. Изоляция — `safeInvoke`, поэтому девять однотипных
   * циклов сводятся к одной строке на хук.
   */
  fanout(rawCtx: PluginHookContext, hook: string, invoke: (plugin: AgentPlugin, ctx: PluginHookContext) => void): void {
    for (const plugin of this.active()) {
      const ctx = this.withExtras(rawCtx, plugin.name);
      safeInvoke(this.log, plugin, hook, () => invoke(plugin, ctx));
    }
  }

  /** Хук сборки промпта; собирает вклады. */
  runOnBuildPrompt(): (string | null)[] {
    return this.active().map(
      (p) =>
        (safeInvoke(this.log, p, "onBuildPrompt", () => p.onBuildPrompt?.() ?? null) as
          string | null) ?? null,
    );
  }

  /**
   * Хук перед тулом. False (любой плагин против) — не выполнять.
   * Возвращает false при блокировке, true при разрешении.
   */
  async runOnBeforeTool(rawCtx: PluginHookContext, call: ToolCall): Promise<boolean> {
    for (const plugin of this.active()) {
      if (plugin.onBeforeTool) {
        try {
          const result = await plugin.onBeforeTool(this.withExtras(rawCtx, plugin.name), call);
          // Контракт плагина разрешает блокировать `false` ИЛИ строкой-причиной
          // (экзекутор тулов понимает оба). Проигнорировать строку здесь —
          // молча не заблокировать, если путь когда-нибудь задействуют.
          if (result === false || typeof result === "string") return false;
        } catch (e) {
          this.log.diagnostic("warn", `plugin "${plugin.name}" onBeforeTool failed`, {
            error: String(e),
          });
        }
      }
    }
    return true;
  }

  /** Хук после тула: отдаёт вызов и результат всем плагинам. */
  async runOnAfterTool(rawCtx: PluginHookContext, call: ToolCall, result: ToolResult): Promise<void> {
    for (const plugin of this.active()) {
      if (plugin.onAfterTool) {
        try {
          await plugin.onAfterTool(this.withExtras(rawCtx, plugin.name), call, result);
        } catch (e) {
          this.log.diagnostic("warn", `plugin "${plugin.name}" onAfterTool failed`, {
            error: String(e),
          });
        }
      }
    }
  }

  /** Хук ошибки агента: рассылает ошибку всем плагинам. */
  async runOnError(rawCtx: PluginHookContext, error: Error): Promise<void> {
    for (const plugin of this.active()) {
      if (plugin.onError) {
        try {
          await plugin.onError(this.withExtras(rawCtx, plugin.name), error);
        } catch (e) {
          this.log.diagnostic("warn", `plugin "${plugin.name}" onError failed`, {
            error: String(e),
          });
        }
      }
    }
  }

  runOnSessionStart(rawCtx: PluginHookContext): void {
    this.fanout(rawCtx, "onSessionStart", (p, ctx) => p.onSessionStart?.(ctx));
  }

  runOnBeforeThink(rawCtx: PluginHookContext): void {
    this.fanout(rawCtx, "onBeforeThink", (p, ctx) => p.onBeforeThink?.(ctx));
  }

  runOnAfterThink(rawCtx: PluginHookContext, response: LLMResponse | null): void {
    this.fanout(rawCtx, "onAfterThink", (p, ctx) => p.onAfterThink?.(ctx, response));
  }

  /** Первая причина, по которой плагин отклоняет финал; иначе null. */
  runOnBeforeFinal(rawCtx: PluginHookContext, text: string): Promise<string | null> {
    return runBeforeFinal(this.active(), this.log, rawCtx, text, (plugin) =>
      this.withExtras(rawCtx, plugin.name),
    );
  }
  runOnSessionEnd(rawCtx: PluginHookContext): void {
    this.fanout(rawCtx, "onSessionEnd", (p, ctx) => p.onSessionEnd?.(ctx));
  }

  runOnToolCall(rawCtx: PluginHookContext): void {
    this.fanout(rawCtx, "onToolCall", (p, ctx) => p.onToolCall?.(ctx));
  }
  runOnPhase(rawCtx: PluginHookContext, phase: AgentPhase): void {
    this.fanout(rawCtx, "onPhase", (p, ctx) => p.onPhase?.(ctx, phase));
  }

  runOnToolStart(rawCtx: PluginHookContext, call: ToolCall): void {
    this.fanout(rawCtx, "onToolStart", (p, ctx) => p.onToolStart?.(ctx, call));
  }

  runOnToolEnd(rawCtx: PluginHookContext, call: ToolCall, result: ToolResult, durationMs: number): void {
    this.fanout(rawCtx, "onToolEnd", (p, ctx) => p.onToolEnd?.(ctx, call, result, durationMs));
  }

  /** Прогоняет текстовый чанк через трансформы; возвращает (возможно заменённый) чанк. */
  runOnText(rawCtx: PluginHookContext, chunk: string): string {
    let out = chunk;
    for (const plugin of this.active()) {
      if (plugin.onText) {
        const ctx = this.withExtras(rawCtx, plugin.name);
        const next = safeInvoke(this.log, plugin, "onText", () => plugin.onText!(ctx, out));
        if (typeof next === "string") out = next;
      }
    }
    return out;
  }
  /** Прогоняет мета-чанк через трансформы; возвращает (возможно заменённый) чанк. */
  runOnMeta(rawCtx: PluginHookContext, chunk: string): string {
    let out = chunk;
    for (const plugin of this.active()) {
      if (plugin.onMeta) {
        const ctx = this.withExtras(rawCtx, plugin.name);
        const next = safeInvoke(this.log, plugin, "onMeta", () => plugin.onMeta!(ctx, out));
        if (typeof next === "string") out = next;
      }
    }
    return out;
  }

  runOnTurnEnd(rawCtx: PluginHookContext, summary: TurnSummary): void {
    this.fanout(rawCtx, "onTurnEnd", (p, ctx) => p.onTurnEnd?.(ctx, summary));
  }

  /**
   * Вызывает `onWebAction` только у плагина-владельца блока. Ошибку не
   * глотаем: веб-модуль превращает её в честный HTTP-код и диагностику.
   */
  async runOnWebAction(
    rawCtx: PluginHookContext,
    pluginName: string,
    req: WebActionRequest,
  ): Promise<WebActionOutcome> {
    const plugin = this.active().find((p) => p.name === pluginName);
    if (!plugin) return "no_plugin";
    if (!plugin.onWebAction) return "no_handler";
    await plugin.onWebAction(this.withExtras(rawCtx, plugin.name), req);
    return "ok";
  }
}
