/**
 * Выбор тулов для схемы LLM: strict allowlist → теги → ручные on/off →
 * экспериментальный гейт. Вынесено из `ToolExecutor` (правило 6): тул-набор
 * растёт быстрее, чем исполнитель.
 */
import type { ToolContext, ToolDefinition } from "./types";
import type { ToolRegistry } from "./registry";
import { filterToolsWithOverrides } from "./filter-tools";
import { enabledExperimentalFor, isExperimentalTool } from "./experimental";
import { allowedToolNames } from "./executor-security";
/** Пул с учётом strict allowlist (он остаётся жёсткой границей). */
function allowedPool(registry: ToolRegistry, ctx: ToolContext): ToolDefinition[] {
  const allow = allowedToolNames(ctx);
  return allow ? registry.getAll().filter((t) => allow.has(t.name)) : registry.getAll();
}

/**
 * Пул для каталога промпта: при выключенном флаге экспериментальные тулы
 * вырезаются целиком, а не показываются как «locked».
 */
export function catalogPool(
  allTools: ToolDefinition[],
  experimentalNames: readonly string[],
): ToolDefinition[] {
  return experimentalNames.length > 0
    ? allTools
    : allTools.filter((t) => !isExperimentalTool(t.name));
}

/**
 * Базовый селектор над готовым пулом: теги → overrides → экспериментальный гейт.
 * Один источник и для схемы LLM, и для каталога/счётчиков промпта.
 */
export function applyToolSelection(
  pool: ToolDefinition[],
  tags: string[],
  overrides: ToolContext["toolOverrides"],
  experimentalNames: readonly string[],
): ToolDefinition[] {
  const selected = filterToolsWithOverrides(pool, tags, overrides);
  const experimental = new Set(experimentalNames);
  const visible = selected.filter((t) => !isExperimentalTool(t.name) || experimental.has(t.name));
  const disabled = new Set(overrides?.disabled ?? []);
  const extra = pool.filter(
    (t) =>
      experimental.has(t.name) &&
      !disabled.has(t.name) &&
      !visible.some((s) => s.name === t.name),
  );
  return [...visible, ...extra];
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
  const pool = allowedPool(registry, ctx).filter((t) => !t.when || t.when(ctx));
  return applyToolSelection(
    pool,
    allow ? [] : (tags ?? ctx.activeToolTags ?? []),
    ctx.toolOverrides,
    enabledExperimentalFor(ctx),
  );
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
