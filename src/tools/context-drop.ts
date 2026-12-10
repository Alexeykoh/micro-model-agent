/**
 * Операции `context`, меняющие историю: drop / pin / expand. Единственная
 * необратимая (до вытеснения handle) операция — `drop`, поэтому у неё обязателен
 * `conclusion`, а защитный хвост и in-flight пакет отсекает менеджер.
 */
import {
  CONTEXT_PROTECT_TAIL,
  THRASH_CAUSE,
  type ContextArgs,
  type ContextDeps,
  type ContextHandler,
  editingDisabled,
  fail,
  fmtTokens,
  manager,
  num,
  ok,
  str,
} from "./context-shared";

/** Убирает диапазон истории и оставляет заглушку с выводом. */
export const dropOp: ContextHandler = async (ctx, args, deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const blocked = editingDisabled(cm);
  if (blocked) return blocked;
  const fromSeq = num(args.fromSeq);
  const toSeq = num(args.toSeq);
  if (fromSeq === null || toSeq === null) return fail("fromSeq and toSeq are required integers");
  const conclusion = str(args.conclusion).trim();
  if (!conclusion) {
    return fail("conclusion is required: one line with what was learned in the dropped range");
  }
  if (conclusion.length > 300) return fail("conclusion is limited to 300 characters");
  const result = cm.editing.drop(fromSeq, toSeq, {
    conclusion,
    protectTail: CONTEXT_PROTECT_TAIL,
    activeCallId: ctx.activeCallId,
  });
  if (!result.ok) {
    deps.log("drop", `from=${fromSeq} to=${toSeq} refused=${result.reason ?? "unknown"}`);
    return fail(`cannot drop seq ${fromSeq}..${toSeq}: ${result.reason ?? "unknown reason"}`);
  }
  deps.log(
    "drop",
    `from=${fromSeq} to=${toSeq} dropped=${result.dropped} before=${result.before} after=${result.after}`,
  );
  if (cm.editing.recordReduction(result.before, result.after)) {
    deps.diagnose(THRASH_CAUSE, "context.edit");
  }
  return ok(
    `dropped ${result.dropped} messages (${fmtTokens(result.before)} → ${fmtTokens(
      result.after,
    )} tokens); handle ${result.handle} (op=expand restores)`,
    {
      handle: result.handle,
      dropped: result.dropped,
      before: result.before,
      after: result.after,
    },
  );
};

/** Защищает/снимает защиту диапазона от `drop`. */
export const pinOp: ContextHandler = async (ctx, args, _deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const fromSeq = num(args.fromSeq);
  const toSeq = num(args.toSeq);
  if (fromSeq === null || toSeq === null) return fail("fromSeq and toSeq are required integers");
  const on = args.on !== false;
  const count = on ? cm.editing.pin(fromSeq, toSeq) : cm.editing.unpin(fromSeq, toSeq);
  return ok(
    on
      ? `pinned ${count} messages (seq ${fromSeq}..${toSeq}); drop will refuse them`
      : `unpinned ${count} messages (seq ${fromSeq}..${toSeq})`,
    { count, fromSeq, toSeq, pinned: on },
  );
};

/** Возвращает выброшенный диапазон на место заглушки. */
export const expandOp: ContextHandler = async (ctx, args, deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const handle = str(args.handle).trim();
  if (!handle) return fail("handle is required (returned by op=drop)");
  const restored = cm.editing.restore(handle);
  deps.log("expand", `handle=${handle} restored=${restored}`);
  if (restored === 0) {
    return fail(
      `nothing to restore for ${handle}: unknown handle, already restored, or the placeholder was compacted away`,
    );
  }
  return ok(`restored ${restored} messages from ${handle}`, { handle, restored });
};

export const DROP_OPS: Record<string, ContextHandler> = {
  drop: dropOp,
  pin: pinOp,
  expand: expandOp,
};

export type { ContextArgs, ContextDeps };
