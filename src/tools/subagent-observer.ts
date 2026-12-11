/**
 * Наблюдатель одного прогона субагента (шов веб-UI).
 *
 * `ToolContext.subagentRuns` необязателен: CLI/service его не ставят. Модуль
 * собирает колбэки `Agent.run` в плоский поток событий и гарантирует ровно один
 * `end` (успех, ошибка, прерывание). Вынесено из `subagent-run.ts` (правило 6).
 */
import type { ToolContext } from "./types";
import type { AgentResult, MetaKind, RetractInfo, ToolEvent } from "../core/types";
import {
  emitSubagentEvent,
  newSubagentRunId,
  type SubagentContextState,
  type SubagentRunEvent,
  type SubagentRunStatus,
  type SubagentRunUsage,
  type SubagentUsageRecord,
} from "./subagent-runs";
import { finishSubagentRun, registerSubagentRun } from "./subagent-registry";
import { EMPTY_HEALTH, recordToolOutcome, type RunHealth } from "./subagent-health";

/** Колбэки, которые получает дочерний `Agent.run`. */
export interface SubagentCallbacks {
  onChunk: (chunk: string) => void;
  onMeta: (meta: string, kind?: MetaKind, info?: RetractInfo) => void;
  onTool: (ev: ToolEvent) => void;
  onPhase: (phase: "thinking" | "done") => void;
  onReasoning: (reasoning: string) => void;
  /** Usage одного LLM-вызова прогона (пишется в журнал сессии). */
  onUsage: (usage: SubagentUsageRecord) => void;
}

/** Потолок частоты контекстных событий (оценка токенов линейна по истории). */
export const CONTEXT_EMIT_MS = 500;

/** Источник заполнения контекста — структурное подмножество `ContextManager`. */
export interface SubagentContextSource {
  getSnapshot(): {
    tokens: number;
    budget: { history: number };
    compactionCount: number;
  };
}

/** Идентичность прогона для `start`. */
export interface SubagentObserverInfo {
  task: string;
  depth: number;
  agent?: string;
  model?: string;
  /** Контекст дочернего агента; без него контекстных событий нет. */
  contextSource?: SubagentContextSource;
}

/** Хендл наблюдателя: `start` до прогона, `finish` — ровно один раз. */
export interface SubagentObserver {
  runId: string;
  callbacks: SubagentCallbacks;
  /** Накопленное здоровье прогона (A7): тулы, чтения, запись, блоки. */
  health(): RunHealth;
  start(): void;
  finish(
    status: SubagentRunStatus,
    iterations: number,
    output?: string,
    error?: string,
    usage?: SubagentRunUsage,
  ): void;
}

/** Создаёт наблюдателя поверх `ctx.subagentRuns` (fail-open). */
export function createSubagentObserver(
  ctx: ToolContext,
  info: SubagentObserverInfo,
): SubagentObserver {
  const runId = newSubagentRunId();
  const startedAt = Date.now();
  let ended = false;
  let toolSeq = 0;
  let lastContextAt = 0;
  let lastContextUsed = -1;
  const health: RunHealth = { ...EMPTY_HEALTH };
  // `Agent.run` не несёт id вызова, если поверхность их не дала — LIFO по имени.
  const pendingIds = new Map<string, string[]>();
  const emit = (event: SubagentRunEvent): void => emitSubagentEvent(ctx, event);
  const readContext = (): SubagentContextState | undefined => {
    if (!info.contextSource) return undefined;
    try {
      const snap = info.contextSource.getSnapshot();
      return {
        used: snap.tokens,
        limit: snap.budget.history,
        ...(snap.compactionCount > 0 ? { compactionCount: snap.compactionCount } : {}),
      };
    } catch {
      return undefined; // fail-open: сломанный источник не влияет на прогон
    }
  };
  const emitContext = (force = false): void => {
    const state = readContext();
    if (!state) return;
    const now = Date.now();
    if (!force && (state.used === lastContextUsed || now - lastContextAt < CONTEXT_EMIT_MS)) return;
    lastContextAt = now;
    lastContextUsed = state.used;
    emit({ kind: "context", runId, at: now, ...state });
  };
  const fallbackCallId = (tool: string, end: boolean): string => {
    const stack = pendingIds.get(tool);
    if (end) return stack?.pop() ?? `srun-tool-${++toolSeq}`;
    const id = `srun-tool-${++toolSeq}`;
    if (stack) stack.push(id);
    else pendingIds.set(tool, [id]);
    return id;
  };

  const callbacks: SubagentCallbacks = {
    onChunk: (chunk) => emit({ kind: "text", runId, chunk }),
    onMeta: (meta, kind) => {
      // Тела тулов идут парой tool_start/tool_end; в note только статусы.
      if (kind === "tool") return;
      emitContext();
      emit({ kind: "note", runId, chunk: meta, ...(kind ? { metaKind: kind } : {}) });
    },
    onTool: (ev) => {
      emitContext();
      const callId = ev.callId ?? fallbackCallId(ev.tool, ev.type === "end");
      if (ev.type === "start") {
        emit({ kind: "tool_start", runId, callId, tool: ev.tool, args: ev.args });
        return;
      }
      emit({
        kind: "tool_end",
        runId,
        callId,
        tool: ev.tool,
        success: !ev.error,
        ...(ev.duration !== undefined ? { durationMs: ev.duration } : {}),
        ...(ev.output !== undefined ? { output: ev.output } : {}),
      });
      recordToolOutcome(health, ev.tool, !ev.error, ev.output);
    },
    onPhase: (phase) => {
      emitContext();
      emit({ kind: "phase", runId, phase });
    },
    onReasoning: (reasoning) => emit({ kind: "reasoning", runId, chunk: reasoning }),
    onUsage: (usage) => emit({ kind: "llm_usage", runId, ...usage }),
  };

  return {
    runId,
    callbacks,
    health(): RunHealth {
      return { ...health };
    },
    start(): void {
      registerSubagentRun({
        runId,
        parentSessionId: ctx.sessionId,
        task: info.task,
        ...(info.agent ? { agent: info.agent } : {}),
        ...(info.model ? { model: info.model } : {}),
        startedAt,
      });
      emit({
        kind: "start",
        runId,
        parentSessionId: ctx.sessionId,
        parentToolCallId: ctx.activeCallId,
        depth: info.depth,
        task: info.task,
        ...(info.agent ? { agent: info.agent } : {}),
        ...(info.model ? { model: info.model } : {}),
        at: startedAt,
      });
      emitContext(true);
    },
    finish(status, iterations, output?, error?, usage?): void {
      if (ended) return;
      ended = true;
      const context = readContext();
      finishSubagentRun(runId, {
        status,
        endedAt: Date.now(),
        iterations,
        ...(error !== undefined ? { error } : {}),
        ...(usage ? { usage } : {}),
        ...(context ? { context } : {}),
      });
      emit({
        kind: "end",
        runId,
        status,
        iterations,
        durationMs: Date.now() - startedAt,
        ...(output !== undefined ? { output } : {}),
        ...(error !== undefined ? { error } : {}),
        ...(usage ? { usage } : {}),
        health: { ...health },
        ...(context ? { context } : {}),
      });
    },
  };
}

/** Создаёт наблюдателя и сразу шлёт `start` (subagent-run.ts на лимите 300). */
export function startSubagentRun(
  ctx: ToolContext,
  contextSource: SubagentContextSource | undefined,
  info: Omit<SubagentObserverInfo, "contextSource">,
): SubagentObserver {
  const observer = createSubagentObserver(ctx, {
    ...info,
    ...(contextSource ? { contextSource } : {}),
  });
  observer.start();
  return observer;
}

/** Итог прогона → статус наблюдателя. */
export function resultStatus(result: AgentResult): SubagentRunStatus {
  if (result.success) return "done";
  return result.interrupted ? "interrupted" : "failed";
}

/** Токены прогона для `end` (undefined — провайдер их не сообщил). */
export function resultUsage(
  result: AgentResult,
): { promptTokens: number; completionTokens: number; totalTokens: number } | undefined {
  if (result.promptTokens === undefined && result.totalTokens === undefined) return undefined;
  return {
    promptTokens: result.promptTokens ?? 0,
    completionTokens: result.completionTokens ?? 0,
    totalTokens: result.totalTokens ?? 0,
  };
}
