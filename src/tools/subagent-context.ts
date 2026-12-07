/**
 * Заполнение контекста прогона для результата тула (терминальный футер).
 * Родитель видит `ctx +N` (дельту), субагенту нужна абсолютная величина —
 * она едет отдельным полем `ToolResult.context`, не смешиваясь с `ctxDelta`.
 */
import type { AgentResult } from "../core/types";
import type { SubagentContextSource } from "./subagent-observer";
import type { SubagentContextState } from "./subagent-runs";
import type { ToolResult } from "./types";

/** Снимок контекста из `ContextManager` субагента (fail-open). */
export function contextFromSource(
  source: SubagentContextSource | undefined,
): SubagentContextState | undefined {
  if (!source) return undefined;
  try {
    const snap = source.getSnapshot();
    return {
      used: snap.tokens,
      limit: snap.budget.history,
      ...(snap.compactionCount > 0 ? { compactionCount: snap.compactionCount } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Снимок из итога `AgentResult` (поля уже посчитаны ядром). */
export function contextFromResult(result: AgentResult): SubagentContextState | undefined {
  if (result.contextUsed === undefined || result.contextLimit === undefined) return undefined;
  return { used: result.contextUsed, limit: result.contextLimit };
}

/** Дополняет результат тула финальным снимком контекста, если он известен. */
export function withContext(result: ToolResult, source?: SubagentContextSource): ToolResult {
  const context = contextFromSource(source);
  return context ? { ...result, context } : result;
}
