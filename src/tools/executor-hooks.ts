/**
 * Обвязка плагин-хуков `ToolExecutor.execute()`: `onBeforeTool`/`onAfterTool`
 * гоняются под общим `AsyncLock` форков (см. `executor.ts`).
 */
import type { ToolContext, ToolResult, ToolCall, PluginHook } from "./types";
import type { PluginHookContext } from "../modules/types";
import { bindWebUiForHook } from "../modules/plugins/dispatch";
import { t } from "../i18n/index";

/** Контекст хука: ToolContext + `ctx.webUi` для плагинного блока в чате. */
function hookContext(ctx: ToolContext, plugin: PluginHook, signal?: AbortSignal): PluginHookContext {
  const name = (plugin as { name?: string }).name || plugin.constructor?.name || "unknown";
  const sessionId = ctx.sessionId ?? ctx.sessionManager?.getActiveMeta?.()?.id;
  // Спред теряет не-enumerable геттеры `sessionId`/`sessionManager`; возвращаем
  // их явно, иначе плагинный мост не знает сессию вызова.
  const base = {
    ...ctx,
    ...(sessionId ? { sessionId } : {}),
    ...(ctx.sessionManager ? { sessionManager: ctx.sessionManager } : {}),
  };
  if (signal) (base as Record<string, unknown>).signal = signal;
  const webUi = bindWebUiForHook(base, name);
  return (webUi ? { ...base, webUi } : base) as unknown as PluginHookContext;
}

/**
 * Прогон `onBeforeTool` по всем плагинам (под hookLock). Возвращает
 * blocked-результат, если плагин отклонил вызов, иначе `null`.
 */
export async function runBeforeToolPlugins(
  ctx: ToolContext,
  call: ToolCall,
  plugins: PluginHook[],
): Promise<ToolResult | null> {
  for (const plugin of plugins) {
    if (!plugin.onBeforeTool) continue;
    try {
      const proceed = await plugin.onBeforeTool(hookContext(ctx, plugin), call);
      if (proceed === false || typeof proceed === "string") {
        const pluginName =
          (plugin as { name?: string }).name || plugin.constructor?.name || "unknown";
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

/** Прогон `onAfterTool` по всем плагинам (под hookLock; `signal` в ctx хука). */
export async function runAfterToolPlugins(
  ctx: ToolContext,
  call: ToolCall,
  result: ToolResult,
  signal: AbortSignal | undefined,
  plugins: PluginHook[],
): Promise<void> {
  for (const plugin of plugins) {
    if (!plugin.onAfterTool) continue;
    try {
      await plugin.onAfterTool(hookContext(ctx, plugin, signal), call, result);
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      ctx.logger.warn(`Plugin onAfterTool error: ${message}`);
    }
  }
}
