/** Плагинный финальный гейт: первый непустой veto выигрывает. */
import type { AgentPlugin, PluginHookContext } from "../types";
import type { PluginLog } from "./log";

export async function runBeforeFinal(
  plugins: AgentPlugin[],
  log: PluginLog,
  rawCtx: PluginHookContext,
  text: string,
  ctxFor: (plugin: AgentPlugin) => PluginHookContext,
): Promise<string | null> {
  for (const plugin of plugins) {
    if (!plugin.onBeforeFinal) continue;
    try {
      const reason = await plugin.onBeforeFinal(ctxFor(plugin), text);
      if (typeof reason === "string" && reason.trim()) return reason.trim();
    } catch (e) {
      log.diagnostic("warn", `plugin "${plugin.name}" onBeforeFinal failed`, {
        error: String(e),
      });
    }
  }
  return null;
}
