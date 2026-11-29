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
} from "../types";
import type { ToolCall, ToolResult } from "../../tools/types";
import type { AgentPhase, LLMResponse } from "../../core/types";
import type { PluginLog } from "./log";

/** Откуда диспетчер берёт текущий активный набор. */
export type PluginsProvider = () => AgentPlugin[];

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
  ) {}

  /** REPL регистрирует мост один раз (см. `PluginManager.setHostBridge`). */
  setHostBridge(bridge: HostBridge | null): void {
    this.bridgeHost = bridge;
  }

  /**
   * Подмешивает host-мост и доступ к настройкам (значение вызывающего побеждает).
   * Контекст копируется: мутации плагина не видны вызывающему.
   */
  private withExtras<T extends object>(ctx: T): T {
    if (!ctx || typeof ctx !== "object") return ctx;
    const raw = ctx as Record<string, unknown>;
    let out = ctx;
    if (this.bridgeHost && raw.hostBridge === undefined) {
      out = { ...(out as object), hostBridge: this.bridgeHost } as T;
    }
    if (this.settingsProvider && raw.settings === undefined) {
      out = { ...(out as object), settings: this.settingsProvider() } as T;
    }
    return out;
  }

  /**
   * Рассылка простого хука. Изоляция — `safeInvoke`, поэтому девять однотипных
   * циклов сводятся к одной строке на хук.
   */
  private fanout(rawCtx: PluginHookContext, hook: string, invoke: (plugin: AgentPlugin, ctx: PluginHookContext) => void): void {
    const ctx = this.withExtras(rawCtx);
    for (const plugin of this.active()) {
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
    const ctx = this.withExtras(rawCtx);
    for (const plugin of this.active()) {
      if (plugin.onBeforeTool) {
        try {
          const result = await plugin.onBeforeTool(ctx, call);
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
    const ctx = this.withExtras(rawCtx);
    for (const plugin of this.active()) {
      if (plugin.onAfterTool) {
        try {
          await plugin.onAfterTool(ctx, call, result);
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
    const ctx = this.withExtras(rawCtx);
    for (const plugin of this.active()) {
      if (plugin.onError) {
        try {
          await plugin.onError(ctx, error);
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
    const ctx = this.withExtras(rawCtx);
    for (const plugin of this.active()) {
      if (plugin.onText) {
        const next = safeInvoke(this.log, plugin, "onText", () => plugin.onText!(ctx, out));
        if (typeof next === "string") out = next;
      }
    }
    return out;
  }

  /** Прогоняет мета-чанк через трансформы; возвращает (возможно заменённый) чанк. */
  runOnMeta(rawCtx: PluginHookContext, chunk: string): string {
    let out = chunk;
    const ctx = this.withExtras(rawCtx);
    for (const plugin of this.active()) {
      if (plugin.onMeta) {
        const next = safeInvoke(this.log, plugin, "onMeta", () => plugin.onMeta!(ctx, out));
        if (typeof next === "string") out = next;
      }
    }
    return out;
  }

  runOnTurnEnd(rawCtx: PluginHookContext, summary: TurnSummary): void {
    this.fanout(rawCtx, "onTurnEnd", (p, ctx) => p.onTurnEnd?.(ctx, summary));
  }
}
