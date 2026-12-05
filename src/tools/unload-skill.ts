/** Фабрика тула выгрузки скилла: возвращает токены в бюджет по требованию модели. */
import { t } from "../i18n/index";
import type { ToolDefinition } from "./types";
import type { SkillsModule } from "../modules/skills/module";
import { estimateTokens } from "../llm/token-counter";
import { nearestSkillNames } from "./load-skill";

/**
 * Зеркало `load_skill`: тот же тег `core`, поэтому тул становится виден
 * вместе с загрузкой. Без аргументов возвращает список загруженных — модели
 * нужны имена, чтобы выгрузить точечно, а не угадывать.
 */
export function createUnloadSkillTool(skillsModule: SkillsModule): ToolDefinition {
  return {
    name: "unload_skill",
    security: { caps: [] },
    icon: "🧹",
    tags: ["core"],
    description:
      "Unload a currently loaded skill to free the skills budget. Call with no arguments to list loaded skills with their token costs. Pass name to unload one skill, or all=true to unload all of them. Unloaded bodies are removed from the system prompt; load them again with load_skill if needed. Use this when load_skill fails because the budget is full. The change affects all sessions in this process.",
    parameters: {
      type: "object",
      properties: {
        name: {
          type: "string",
          description: "Exact name of a loaded skill to unload (call with no args to list them)",
        },
        all: {
          type: "boolean",
          description: "Unload every currently loaded skill",
        },
      },
      required: [],
    },
    handler: async (ctx, args) => {
      // Сессионный инстанс из ctx; замыкание фабрики — фолбэк для прямых вызовов.
      const mod = ctx.skillsModule ?? skillsModule;
      const name = args.name ? String(args.name) : undefined;
      const all = args.all === true || args.all === "true";

      if (all) {
        const loaded = mod.getLoaded();
        if (loaded.length === 0) {
          return { success: false, output: t("tool.skill_unload_none") };
        }
        for (const skill of loaded) mod.unload(skill.name);
        return {
          success: true,
          output: t("tool.skill_unloaded_all", {
            count: loaded.length,
            remaining: mod.getEffectiveBudget().remaining,
          }),
        };
      }

      if (!name) {
        const loaded = mod.getLoaded();
        if (loaded.length === 0) {
          return { success: true, output: t("tool.skill_unload_none") };
        }
        const list = loaded
          .map((s) => `- ${s.name} (${estimateTokens(s.content)} tokens)`)
          .join("\n");
        const budget = mod.getEffectiveBudget();
        return {
          success: true,
          output: t("tool.skill_unload_list", { list, used: budget.used, total: budget.total }),
        };
      }

      if (!mod.unload(name)) {
        const loadedNames = mod.getLoaded().map((s) => s.name);
        const nearest = nearestSkillNames(name, loadedNames);
        const suggest =
          nearest.length > 0 ? `\n\n${t("tool.skill_did_you_mean")}: ${nearest.join(", ")}` : "";
        const hint =
          loadedNames.length > 0
            ? `\n\n${t("tool.skill_loaded_hint")}: ${loadedNames.join(", ")}`
            : "";
        return {
          success: false,
          output: t("tool.skill_unload_not_loaded", { name }) + suggest + hint,
          errorMeta: {
            code: "skill_not_loaded",
            retryable: true,
            hint: nearest.length > 0 ? nearest.join(", ") : undefined,
          },
        };
      }

      return {
        success: true,
        output: t("tool.skill_unloaded", {
          name,
          remaining: mod.getEffectiveBudget().remaining,
        }),
      };
    },
  };
}
