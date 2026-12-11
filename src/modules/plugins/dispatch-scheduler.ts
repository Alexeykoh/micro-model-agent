// Подмешивание ctx.scheduler в контекст хука плагина.
import type { PluginScheduler } from "../types";

export type SchedulerProvider = (plugin: string) => PluginScheduler | undefined;

export function withScheduler<T extends object>(
  out: T,
  raw: Record<string, unknown>,
  plugin: string | undefined,
  provider?: SchedulerProvider,
): T {
  const scheduler = plugin && provider?.(plugin);
  return scheduler && raw.scheduler === undefined ? ({ ...(out as object), scheduler } as T) : out;
}
