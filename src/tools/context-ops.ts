/**
 * Операции `context`, работающие на существующем API менеджера: stats, compact,
 * forget_tools, note. Drop/pin/expand — в `context-drop.ts`, playbook — в
 * `context-playbook.ts`.
 */
import type { ToolContext, ToolResult } from "./types";
import {
  CONTEXT_PROTECT_TAIL,
  THRASH_CAUSE,
  NOTE_BLOCKS,
  NOTE_LIMITS,
  type ContextArgs,
  type ContextDeps,
  type ContextHandler,
  type NoteBlock,
  boardSnapshot,
  editingDisabled,
  fail,
  formatNote,
  fmtTokens,
  manager,
  noteKey,
  num,
  ok,
  str,
} from "./context-shared";

function isNoteBlock(value: string): value is NoteBlock {
  return (NOTE_BLOCKS as readonly string[]).includes(value);
}

/** Read-only снимок контекста: что занято и что будет уплотнено. */
export const statsOp: ContextHandler = async (ctx, _args, deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const b = cm.getBreakdown();
  const window = b.window || 1;
  const pct = Math.round((b.used / window) * 100);
  const book = cm.editing.droppedCount;
  const boardChars = boardSnapshot(cm).length;
  const lines = [
    `context ${fmtTokens(b.used)} / ${fmtTokens(window)} (${pct}%)`,
    `system ${fmtTokens(b.system)} · tools ${fmtTokens(b.tools)} · history ${fmtTokens(b.history)} · free ${fmtTokens(b.free)}`,
    `quality ${cm.getQuality()} · compactions ${cm.getCompactionCount()} · since last ${cm.getIterationsSinceCompaction()}`,
    `board ${boardChars} chars · dropped ${book} ranges · pinned ${cm.editing.pinnedCount} messages`,
    cm.needsCompaction()
      ? `next compaction: due now (history ${fmtTokens(b.history)} > ${fmtTokens(cm.getHistoryLimit())})`
      : `next compaction: at ${fmtTokens(cm.getHistoryLimit())} history tokens`,
  ];
  deps.log("stats", `used=${b.used} window=${window}`);
  return ok(lines.join("\n"), {
    used: b.used,
    window,
    breakdown: b,
    quality: cm.getQuality(),
    compactionCount: cm.getCompactionCount(),
    iterationsSinceCompaction: cm.getIterationsSinceCompaction(),
    needsCompaction: cm.needsCompaction(),
    dropped: book,
    pinned: cm.editing.pinnedCount,
  });
};

/** Компакция сейчас; `focus` сохраняется для следующей LLM-сводки. */
export const compactOp: ContextHandler = async (ctx, args, deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const blocked = editingDisabled(cm);
  if (blocked) return blocked;
  const before = cm.getEstimatedTokens();
  const keep = num(args.keep);
  const focus = str(args.focus).trim().slice(0, 400);
  if (focus) cm.setStandingDirective("context_focus", focus);
  const result = cm.compactAdaptive(keep !== null ? { keepLastN: keep } : undefined);
  const after = cm.getEstimatedTokens();
  if (!result) {
    deps.log("compact", `before=${before} after=${after} result=none`);
    if (cm.editing.recordReduction(before, after)) deps.diagnose(THRASH_CAUSE, "context.edit");
    return ok("nothing to compact: history is already within the keep window", {
      before,
      after,
      stage: null,
      focusSaved: Boolean(focus),
    });
  }
  const saved = focus ? "; focus saved for next LLM summary" : "";
  deps.log("compact", `before=${before} after=${after} stage=${result.strategy}`);
  if (cm.editing.recordReduction(before, after)) deps.diagnose(THRASH_CAUSE, "context.edit");
  return ok(
    `compacted to ${fmtTokens(after)} tokens (${result.strategy}, removed ${result.removedTurns} turns)${saved}`,
    { before, after, stage: result.strategy, focusSaved: Boolean(focus) },
  );
};

/** Выбрасывает старые tool-результаты, оставляя последние `keep`. */
export const forgetToolsOp: ContextHandler = async (ctx, args, deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const blocked = editingDisabled(cm);
  if (blocked) return blocked;
  const requested = num(args.keep);
  const keep = Math.min(20, Math.max(1, requested ?? cm.getToolResultKeep()));
  const before = cm.getEstimatedTokens();
  const dropped = cm.pruneStaleToolResults(keep, CONTEXT_PROTECT_TAIL);
  const after = cm.getEstimatedTokens();
  deps.log("forget_tools", `keep=${keep} dropped=${dropped} before=${before} after=${after}`);
  if (cm.editing.recordReduction(before, after)) deps.diagnose(THRASH_CAUSE, "context.edit");
  if (dropped === 0) {
    return ok(
      `nothing to forget: ${keep} most recent tool results kept, no older results outside the protected tail`,
      { dropped, before, after },
    );
  }
  return ok(
    `dropped ${dropped} tool results (~${fmtTokens(before - after)} tokens); kept last ${keep}`,
    { dropped, before, after },
  );
};

/** Блокнот: replace/append/delete одной секции. */
export const noteOp: ContextHandler = async (ctx, args, deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const block = str(args.block);
  if (!isNoteBlock(block)) {
    return fail(`block must be one of: ${NOTE_BLOCKS.join(", ")}`);
  }
  const op = str(args.noteOp) || "replace";
  if (!["replace", "append", "delete"].includes(op)) {
    return fail("noteOp must be one of: replace, append, delete");
  }
  const key = noteKey(block);
  if (op === "delete") {
    cm.clearStandingDirective(key);
    deps.log("note", `block=${block} op=delete`);
    return ok(`cleared ${block}`, { block, op });
  }
  const text = str(args.text).trim();
  if (!text) return fail("text is required for replace/append");
  const prev = op === "append" ? cm.standingDirectives.get(key) ?? "" : "";
  const limit = NOTE_LIMITS[block];
  let next = prev ? `${prev}\n${text}` : text;
  if (next.length > limit) next = `${next.slice(0, Math.max(0, limit - 14))}…[truncated]`;
  cm.setStandingDirective(key, formatNote(block, next));
  deps.log("note", `block=${block} op=${op} chars=${next.length}`);
  const snapshot = boardSnapshot(cm);
  return ok(`[${block}] updated (${next.length}/${limit} chars)\n${snapshot}`, {
    block,
    op,
    chars: next.length,
    limit,
  });
};

/** Все операции на готовом API менеджера. */
export const CORE_OPS: Record<string, ContextHandler> = {
  stats: statsOp,
  compact: compactOp,
  forget_tools: forgetToolsOp,
  note: noteOp,
};

/** Хелпер для drop-ветки: общий контракт защитного хвоста. */
export function protectTail(): number {
  return CONTEXT_PROTECT_TAIL;
}

export type { ContextArgs, ContextDeps };
export type { ToolContext, ToolResult };
