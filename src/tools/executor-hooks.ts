/**
 * Обвязка плагин-хуков `ToolExecutor.execute()`: `onBeforeTool`/`onAfterTool`
 * гоняются под общим `AsyncLock` форков (см. `executor.ts`).
 */
import type { ToolContext, ToolResult, ToolCall, PluginHook, PluginManager } from "./types";
import type { PluginHookContext } from "../modules/types";
import { bindWebUiForHook } from "../modules/plugins/dispatch";
import { t } from "../i18n/index";

function pluginNameOf(plugin: unknown): string {
  const p = plugin as { name?: string; constructor?: { name?: string } };
  return p.name || p.constructor?.name || "unknown";
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/** Контекст хука: ToolContext + плагинные поля, дескрипторы (геттеры) сохранены. */
function hookContext(
  ctx: ToolContext,
  plugin: unknown,
  signal?: AbortSignal,
  manager?: PluginManager,
): PluginHookContext {
  const name = pluginNameOf(plugin);
  // Копия по дескрипторам: не-enumerable геттеры ToolContext (config, sessionId,
  // sessionManager, capabilities…) остаются живыми, в отличие от спреда.
  const base = Object.create(
    Object.getPrototypeOf(ctx),
    Object.getOwnPropertyDescriptors(ctx),
  ) as Record<string, unknown>;
  if (signal) setOwn(base, "signal", signal);
  const enriched = manager?.enrichPluginContext
    ? manager.enrichPluginContext(base, name)
    : base;
  if (enriched.webUi === undefined) {
    const sessionId = ctx.sessionId ?? ctx.sessionManager?.getActiveMeta?.()?.id;
    const withSession = sessionId ? { ...enriched, sessionId } : enriched;
    const webUi = bindWebUiForHook(withSession as Parameters<typeof bindWebUiForHook>[0], name);
    if (webUi) setOwn(enriched, "webUi", webUi);
  }
  return enriched as PluginHookContext;
}

/**
 * Прогон `onBeforeTool` по всем плагинам (под hookLock). Возвращает
 * blocked-результат, если плагин отклонил вызов, иначе `null`.
 */
export async function runBeforeToolPlugins(
  ctx: ToolContext,
  call: ToolCall,
  plugins: PluginHook[],
  manager?: PluginManager,
): Promise<ToolResult | null> {
  for (const plugin of plugins) {
    if (!plugin.onBeforeTool) continue;
    try {
      const proceed = await plugin.onBeforeTool(hookContext(ctx, plugin, undefined, manager), call);
      if (proceed === false || typeof proceed === "string") {
        const pluginName = pluginNameOf(plugin);
        const reason = typeof proceed === "string" ? proceed : undefined;
        return {
          success: false,
          blocked: true,
          data: { pluginBlockedBy: pluginName, reason: reason ?? "" },
          output: reason
            ? t("tool.blocked_reason", { plugin: pluginName, reason })
            : t("tool.blocked", { plugin: pluginName }),
          toolCallId: call.id,
        };
      }
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      ctx.logger.warn(`Plugin onBeforeTool error: ${message}`);
    }
  }
  return null;
}

/** Прогон `onAfterTool` по всем плагинам (под hookLock; signal в ctx хука). */
export async function runAfterToolPlugins(
  ctx: ToolContext,
  call: ToolCall,
  result: ToolResult,
  signal: AbortSignal | undefined,
  plugins: PluginHook[],
  manager?: PluginManager,
): Promise<void> {
  for (const plugin of plugins) {
    if (!plugin.onAfterTool) continue;
    try {
      await plugin.onAfterTool(hookContext(ctx, plugin, signal, manager), call, result);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      ctx.logger.warn(`Plugin onAfterTool error: ${message}`);
    }
  }
}
