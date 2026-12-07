/**
 * Резолв `expert_tag` субагента: конфиг эксперта или готовый отказ.
 *
 * Вынесено из `subagent-run.ts` (правило 6: файл на границе 300 строк). Отказ
 * обязан оставить след в `audit.jsonl` и объяснить модели разницу «эксперт vs
 * скилл» — иначе модель повторяет тот же вызов (`ses_mvoac9q9`, дефект D5).
 */
import type { ToolContext } from "./types";
import type { ExpertConfig } from "../config/types";
import { getExpertConfig } from "../config/experts";
import { logSecurityBlock } from "../modules/security/audit-log";
import { resolveSubagentIsolation, type SubagentIsolation } from "./subagent-isolation";

/** Итог резолва: либо конфиг эксперта, либо текст отказа для модели. */
export interface ExpertLookup {
  expert?: ExpertConfig;
  /** Готовый ответ тулу (уже с `[SECURITY BLOCKED]` и записью в audit). */
  refusal?: string;
}

/**
 * Ищет эксперта по тегу. Неизвестный тег логируется и превращается в отказ с
 * перечнем сконфигурированных значений.
 */
export function lookupExpertTag(ctx: ToolContext, expertTag: string): ExpertLookup {
  const expert = getExpertConfig(ctx.config, expertTag);
  if (expert) return { expert };

  const known = Object.keys(ctx.config.experts ?? {});
  const reason = `Unknown expert_tag "${expertTag}"`;
  logSecurityBlock(ctx.sessionId, "tool_call", reason, `expert_tag: ${expertTag}`);
  return {
    refusal:
      `[SECURITY BLOCKED] ${reason}. Known experts: [${known.join(", ") || "none"}]. ` +
      "expert_tag is a configured expert from config.experts, not a skill name — skills are " +
      "loaded with load_skill. Pass tool_tags to choose the sub-agent's tools explicitly.",
  };
}

/** Всё, что сабагент берёт из `expert_tag` и аргументов вызова. */
export interface SubagentExpertSetup {
  toolTags?: string[];
  model?: string;
  provider?: string;
  config?: ExpertConfig;
  isolation?: SubagentIsolation;
  refusal?: string;
}

/**
 * Резолв тегов/модели/изоляции одним швом. Вынесено из `subagent-run.ts`
 * (правило 6: файл на границе 300 строк). Неизвестный режим изоляции — отказ
 * до спавна, без тихого фолбэка на общий workspace.
 */
export function resolveSubagentExpert(
  ctx: ToolContext,
  args: { tool_tags?: unknown; expert_tag?: unknown; isolation?: unknown },
): SubagentExpertSetup {
  const explicitTags = args.tool_tags ? (args.tool_tags as string[]) : undefined;
  const expertTag = args.expert_tag ? String(args.expert_tag) : undefined;
  let toolTags = explicitTags;
  let model: string | undefined;
  let provider: string | undefined;
  let config: ExpertConfig | undefined;
  if (expertTag) {
    const lookup = lookupExpertTag(ctx, expertTag);
    if (lookup.refusal) return { refusal: lookup.refusal };
    config = lookup.expert;
    model = lookup.expert?.model;
    provider = lookup.expert?.provider;
    if (!toolTags || toolTags.length === 0) toolTags = lookup.expert?.tool_tags;
  }
  const isolationResult = resolveSubagentIsolation(args.isolation, config);
  if (isolationResult.error) return { refusal: isolationResult.error };
  return { toolTags, model, provider, config, isolation: isolationResult.isolation };
}
