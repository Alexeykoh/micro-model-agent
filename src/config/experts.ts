// Эксперты: доступ к конфигу эксперта по тегу и валидация tool_tags.
import type { AppConfig, ExpertConfig } from "./types";

/** Конфиг эксперта по тегу. Нет такого — undefined. */
export function getExpertConfig(config: AppConfig, tag: string): ExpertConfig | undefined {
  return config.experts?.[tag];
}

/** Проверяет tool_tags всех экспертов против известных тегов. Возвращает список ошибок. */
export function validateExpertConfig(config: AppConfig, allToolTags: string[]): string[] {
  const errors: string[] = [];
  const knownTags = new Set(allToolTags);

  for (const [name, expert] of Object.entries(config.experts || {})) {
    for (const tag of expert.tool_tags) {
      if (!knownTags.has(tag)) {
        errors.push(
          `Expert "${name}" references unknown tool_tag "${tag}". Known tags: ${Array.from(knownTags).join(", ")}`,
        );
      }
    }
    if (expert.effort !== undefined && !["low", "medium", "high"].includes(expert.effort)) {
      errors.push(`Expert "${name}" has invalid effort "${String(expert.effort)}"`);
    }
    if (
      expert.max_turns !== undefined &&
      (!Number.isInteger(expert.max_turns) || expert.max_turns < 1 || expert.max_turns > 200)
    ) {
      errors.push(`Expert "${name}" has invalid max_turns "${String(expert.max_turns)}" (expected 1..200)`);
    }
    if (
      expert.cache_ttl_ms !== undefined &&
      (!Number.isInteger(expert.cache_ttl_ms) ||
        expert.cache_ttl_ms < 0 ||
        expert.cache_ttl_ms > 3600000)
    ) {
      errors.push(
        `Expert "${name}" has invalid cache_ttl_ms "${String(expert.cache_ttl_ms)}" (expected 0..3600000)`,
      );
    }
    if (expert.isolation !== undefined && expert.isolation !== "worktree") {
      errors.push(`Expert "${name}" has invalid isolation "${String(expert.isolation)}"`);
    }
  }

  return errors;
}
