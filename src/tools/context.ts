/**
 * Тулу `context` — экспериментальное агентское редактирование контекста
 * (`experimental.contextEditing`, default off). Один вход, операции — handler-map
 * (правило «подкоманды через Record»). Видимость тула решает
 * `ToolExecutor.selectForLLM`, не этот модуль.
 *
 * Контракт: `docs/specs/2026-12-10-agent-context-editing-design.md`.
 */
import type { ToolDefinition, ToolResult } from "./types";
import { CORE_OPS } from "./context-ops";
import { DROP_OPS } from "./context-drop";
import { PLAYBOOK_OPS } from "./context-playbook";
import {
  CONTEXT_OPS,
  CONTEXT_OP_SET,
  NOTE_BLOCKS,
  type ContextArgs,
  type ContextDeps,
  type ContextHandler,
  fail,
  str,
} from "./context-shared";
import { PLAYBOOK_SECTIONS } from "../core/context/playbook";

/** Все операции: handler-map, а не цепочка if. */
const OPS: Record<string, ContextHandler> = {
  ...CORE_OPS,
  ...DROP_OPS,
  ...PLAYBOOK_OPS,
};

/** Модельный контракт: что можно делать и чего делать нельзя. */
const DESCRIPTION = [
  "[EXPERIMENTAL] Inspect and edit your own context window.",
  "Use stats to see what occupies the window. Use compact to compress now (optional focus is applied by the next LLM summary). Use forget_tools to drop stale raw tool results while keeping the most recent ones. Use note to keep a small always-surviving board (task/findings/decisions/dead_ends/open_questions). Use playbook to record durable lessons with helpful/harmful counters across sessions. Use drop only to discard a dead-end range, with a one-line conclusion; drop is refused near the end of the history, around the current turn task, and for the in-flight tool call. pin protects a range from drop; expand restores a dropped range by handle.",
  "Every successful call is logged. This tool is experimental and off by default.",
].join(" ");

/** Диспетчер: одна операция на вызов, неизвестная — отказ без мутаций. */
export const contextTool: ToolDefinition = {
  name: "context",
  security: { caps: [] },
  icon: "🧠",
  description: DESCRIPTION,
  tags: ["experimental"],
  boundedOutput: true,
  // Мутирует общее состояние сессии: параллельный запуск с соседями запрещён.
  parallelizable: false,
  parameters: {
    type: "object",
    properties: {
      op: {
        type: "string",
        enum: [...CONTEXT_OPS],
        description: "Operation to perform",
      },
      reason: {
        type: "string",
        description: "Short reason for the log (optional)",
      },
      focus: {
        type: "string",
        description: "compact: what the next LLM summary must preserve (≤400 chars)",
      },
      keep: {
        type: "number",
        description: "compact/forget_tools: how many recent messages/tool results to keep (1..20)",
      },
      block: {
        type: "string",
        enum: [...NOTE_BLOCKS],
        description: "note: which board section to edit",
      },
      noteOp: {
        type: "string",
        enum: ["replace", "append", "delete"],
        description: "note: edit mode (default replace)",
      },
      text: {
        type: "string",
        description: "note/playbook: text to store",
      },
      playbookOp: {
        type: "string",
        enum: ["add", "update", "delete", "list"],
        description: "playbook: action (default list)",
      },
      id: {
        type: "string",
        description: "playbook: item id (p1, p2, …)",
      },
      section: {
        type: "string",
        enum: [...PLAYBOOK_SECTIONS],
        description: "playbook: item section",
      },
      counter: {
        type: "string",
        enum: ["helpful", "harmful"],
        description: "playbook: bump this counter on the item",
      },
      evidence: {
        type: "string",
        description: "playbook: optional reference (session id, iteration)",
      },
      fromSeq: {
        type: "number",
        description: "drop/pin: first message seq (inclusive)",
      },
      toSeq: {
        type: "number",
        description: "drop/pin: last message seq (inclusive)",
      },
      conclusion: {
        type: "string",
        description: "drop: one line with what was learned (required)",
      },
      on: {
        type: "boolean",
        description: "pin: true to pin (default), false to unpin",
      },
      handle: {
        type: "string",
        description: "expand: handle returned by drop",
      },
    },
    required: ["op"],
  },
  handler: async (ctx, rawArgs): Promise<ToolResult> => {
    const args = rawArgs as ContextArgs;
    const op = str(args.op).trim();
    if (!CONTEXT_OP_SET.has(op)) {
      return fail(`op must be one of: ${CONTEXT_OPS.join(", ")}`);
    }
    const reason = str(args.reason).trim().slice(0, 200);
    const deps: ContextDeps = {
      log: (name, detail) => {
        const line = reason ? `${detail} reason=${reason}` : detail;
        ctx.sessionLog?.contextEdit?.(name, line);
      },
      diagnose: (cause, operation = "context.playbook") => {
        ctx.onDiagnostic?.({
          source: "tool:context",
          operation,
          kind: "degraded",
          cause,
          recoverable: true,
        });
      },
    };
    const handler = OPS[op];
    if (!handler) return fail(`op ${op} is not implemented`);
    return handler(ctx, args, deps);
  },
};
