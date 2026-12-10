/**
 * Выбор тулов для схемы LLM: strict allowlist → теги → ручные on/off →
 * экспериментальный гейт. Вынесено из `ToolExecutor` (правило 6): тул-набор
 * растёт быстрее, чем исполнитель.
 */
import type { ToolContext, ToolDefinition } from "./types";
import type { ToolRegistry } from "./registry";
import { filterToolsWithOverrides } from "./filter-tools";
import { enabledExperimentalTools, isExperimentalTool } from "./experimental";
import { allowedToolNames } from "./executor-security";

/** Пул с учётом strict allowlist (он остаётся жёсткой границей). */
function allowedPool(registry: ToolRegistry, ctx: ToolContext): ToolDefinition[] {
  const allow = allowedToolNames(ctx);
  return allow ? registry.getAll().filter((t) => allow.has(t.name)) : registry.getAll();
}

/**
 * Allowlist → теги → ручные on/off. Экспериментальный тул при включённом флаге
 * виден независимо от тегов, но не обходит allowlist и `disabled`.
 */
export function selectToolsForLLM(
  registry: ToolRegistry,
  ctx: ToolContext,
  tags?: string[],
): ToolDefinition[] {
  const allow = allowedToolNames(ctx);
  const pool = allowedPool(registry, ctx);
  const selected = filterToolsWithOverrides(
    pool,
    allow ? [] : (tags ?? ctx.activeToolTags ?? []),
    ctx.toolOverrides,
  );
  const experimental =
    ctx.experimentalToolsEnabled === false
      ? new Set<string>()
      : new Set(enabledExperimentalTools(ctx.config));
  const visible = selected.filter((t) => !isExperimentalTool(t.name) || experimental.has(t.name));
  const disabled = new Set(ctx.toolOverrides?.disabled ?? []);
  const extra = pool.filter(
    (t) =>
      experimental.has(t.name) &&
      !disabled.has(t.name) &&
      !visible.some((s) => s.name === t.name),
  );
  return [...visible, ...extra];
}

/** Теги тулов, реально попавших в схему (B12-гейт). */
export function visibleToolTags(
  registry: ToolRegistry,
  ctx: ToolContext,
  tags?: string[],
): Set<string> {
  const out = new Set<string>();
  for (const def of selectToolsForLLM(registry, ctx, tags)) {
    for (const tag of registry.get(def.name)?.tags ?? []) out.add(tag);
  }
  return out;
}

/** Определения тулов для схемы LLM. */
export function toolDefinitionsForLLM(
  registry: ToolRegistry,
  ctx: ToolContext,
  tags?: string[],
): Array<{
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  boundedOutput?: boolean;
}> {
  return selectToolsForLLM(registry, ctx, tags).map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
    boundedOutput: t.boundedOutput,
  }));
}
