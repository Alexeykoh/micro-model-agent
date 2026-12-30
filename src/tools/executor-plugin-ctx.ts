// Контекст для handler'а тула плагина: обогащаем ctx через PluginManager
// (settings/webUi/hostBridge/scheduler), иначе плагин видит пустые настройки.
import type { PluginManager, ToolContext } from "./types";
import type { RegisteredTool } from "./registry";

function pluginOwnerOf(tool: RegisteredTool): string | undefined {
  const owner = typeof tool.owner === "string" ? tool.owner : "";
  if (owner.startsWith("plugin:")) return owner.slice("plugin:".length);
  for (const tag of tool.tags ?? []) {
    if (tag.startsWith("plugin:")) return tag.slice("plugin:".length);
  }
  return undefined;
}

/** ctx для вызова handler'а: для плагинных тулов — обогащённый, для ядра — исходный. */
export function pluginHandlerContext(
  ctx: ToolContext,
  tool: RegisteredTool,
  manager: PluginManager,
): ToolContext {
  const owner = pluginOwnerOf(tool);
  if (!owner || !manager.enrichPluginContext) return ctx;
  return manager.enrichPluginContext(ctx, owner) as unknown as ToolContext;
}
