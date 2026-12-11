/**
 * Операция `context playbook`: инкрементальные bullet'ы-уроки с id и счётчиками
 * helpful/harmful. Хранилище — `.mma/playbook.json` рядом с леджером; блок
 * промпта `## Playbook` собирается из него же (`prompt-assembler`).
 */
import { playbookPath } from "../core/context/notes-path";
import { PLAYBOOK_SECTIONS, getPlaybook, isPlaybookSection } from "../core/context/playbook";
import {
  type ContextArgs,
  type ContextDeps,
  type ContextHandler,
  fail,
  manager,
  ok,
  str,
} from "./context-shared";

function sameText(a: string, b: string): boolean {
  return a.trim().replace(/\s+/g, " ").toLowerCase() === b.trim().replace(/\s+/g, " ").toLowerCase();
}

/** add/update/delete/list. */
export const playbookOp: ContextHandler = async (ctx, args, deps) => {
  const cm = manager(ctx);
  if (!cm) return fail("context manager is unavailable in this surface");
  const path = playbookPath(ctx.baseDir, ctx.config.contextBudget?.notesPath);
  const book = getPlaybook(path, deps.diagnose);
  const op = str(args.playbookOp).trim() || "list";

  if (op === "list") {
    const items = book.list().slice(0, 20);
    if (items.length === 0) {
      return ok("playbook is empty", { items: [], size: 0 });
    }
    const lines = items.map(
      (it) => `[${it.id}] (${it.section}) ${it.text} (helpful ${it.helpful}, harmful ${it.harmful})`,
    );
    return ok(lines.join("\n"), { size: book.size(), items });
  }

  if (op === "add") {
    const text = str(args.text).trim();
    if (!text) return fail("text is required for playbookOp=add");
    const section = str(args.section).trim() || "other";
    if (!isPlaybookSection(section)) {
      return fail(`section must be one of: ${PLAYBOOK_SECTIONS.join(", ")}`);
    }
    const evidence = str(args.evidence).trim() || undefined;
    const { item, deduped } = book.add(section, text, evidence);
    deps.log("playbook", `add id=${item.id} deduped=${deduped}`);
    return ok(
      deduped
        ? `[${item.id}] already in playbook; helpful counter incremented to ${item.helpful}`
        : `added [${item.id}] (${item.section})`,
      { item, deduped, size: book.size() },
    );
  }

  const id = str(args.id).trim();
  if (!id) return fail(`id is required for playbookOp=${op}`);

  if (op === "delete") {
    const removed = book.remove(id);
    deps.log("playbook", `delete id=${id} removed=${removed}`);
    return removed ? ok(`removed [${id}]`, { size: book.size() }) : fail(`unknown playbook item ${id}`);
  }

  if (op === "update") {
    const text = str(args.text);
    const counter = str(args.counter);
    if (!text && !counter) return fail("playbookOp=update needs text or counter");
    if (counter && counter !== "helpful" && counter !== "harmful") {
      return fail("counter must be helpful or harmful");
    }
    if (text) {
      const duplicate = book
        .list()
        .some((it) => it.id !== id && sameText(it.text, text));
      if (duplicate) return fail(`text already exists in another playbook item; use playbookOp=add to bump it`);
    }
    const item = book.update(id, {
      ...(text ? { text } : {}),
      ...(counter ? { counter: counter as "helpful" | "harmful" } : {}),
    });
    if (!item) return fail(`unknown playbook item ${id}`);
    deps.log("playbook", `update id=${id} counter=${counter || "none"}`);
    return ok(`[${item.id}] updated`, { item });
  }

  return fail("playbookOp must be one of: add, update, delete, list");
};

export const PLAYBOOK_OPS: Record<string, ContextHandler> = { playbook: playbookOp };

export type { ContextArgs, ContextDeps };
