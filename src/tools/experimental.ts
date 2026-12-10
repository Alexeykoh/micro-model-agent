/**
 * Экспериментальные тулы (`experimental.*`). Один источник правды — список
 * имён, который bootstrap кладёт в `ToolContext.experimentalToolNames`, и
 * `ToolExecutor.selectForLLM` решает видимость. Хендлеры флаг не читают.
 *
 * Субагент список не наследует: `subagent_run` чистит его на форке, поэтому
 * экспериментальный тул не протекает в дочерний контекст.
 */
import type { AppConfig } from "../config/types";

/** Имена, которые считаются экспериментальными. */
export const EXPERIMENTAL_TOOL_NAMES = ["context"] as const;

/** Имена, разрешённые текущим конфигом (пусто — флаг выключен). */
export function enabledExperimentalTools(config: AppConfig | undefined): string[] {
  return config?.experimental?.contextEditing === true ? ["context"] : [];
}

/** Разрешённые имена с учётом хард-выключателя поверхности (субагент). */
export function enabledExperimentalFor(ctx: {
  config?: AppConfig;
  experimentalToolsEnabled?: boolean;
}): string[] {
  return ctx.experimentalToolsEnabled === false ? [] : enabledExperimentalTools(ctx.config);
}

export function isExperimentalTool(name: string): boolean {
  return (EXPERIMENTAL_TOOL_NAMES as readonly string[]).includes(name);
}
