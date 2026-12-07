/**
 * Разрешение режима изоляции сабагента (спека 2026-12-07-subagent-worktree-isolation).
 * Чистая функция: аргумент вызова имеет приоритет над конфигом эксперта,
 * неизвестное значение отвергается, а не молча игнорируется (fail closed).
 */
import type { ExpertConfig } from "../config/types-experts";

export type SubagentIsolation = "worktree";

export interface IsolationResolution {
  isolation?: SubagentIsolation;
  error?: string;
}

/** Явный аргумент тула перекрывает `expert.isolation`; пустой — берём из эксперта. */
export function resolveSubagentIsolation(
  explicit: unknown,
  expert: ExpertConfig | undefined,
): IsolationResolution {
  if (explicit !== undefined && explicit !== null && explicit !== "worktree") {
    return { error: `Unknown isolation mode: ${String(explicit)}. Expected "worktree".` };
  }
  const isolation =
    explicit === "worktree" || expert?.isolation === "worktree" ? "worktree" : undefined;
  return { isolation };
}
