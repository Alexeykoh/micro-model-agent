// Восстановление содержимого черновика для pre-write проверки (вынесено из
// write-check.ts по правилу 6 AGENTS).
import { existsSync, readFileSync } from "fs";
import type { ToolCall } from "../../tools/types";

/** Все тулы, которые меняют файл на диске и должны уведомлять LSP-watcher. */
export function isWriteLikeCall(call: ToolCall): boolean {
  return (
    call.name === "write_file" ||
    call.name === "edit_file" ||
    call.name === "patch_file" ||
    call.name === "append_file"
  );
}

/** Кандидат на LSP-проверку: append_file проверяем только на финальном чанке. */
export function isCheckableWriteCall(call: ToolCall): boolean {
  if (!isWriteLikeCall(call)) return false;
  if (call.name === "append_file") return call.arguments.final === true;
  return true;
}

function applyExact(current: string, oldStr: string, newStr: string): string | null {
  const norm = current.replace(/\r\n/g, "\n");
  const oldNorm = oldStr.replace(/\r\n/g, "\n");
  if (!oldStr) return null;
  const idx = norm.indexOf(oldNorm);
  if (idx === -1) return null;
  return norm.slice(0, idx) + newStr + norm.slice(idx + oldNorm.length);
}

/** Текст, который тул собирается записать; null — если восстановить нельзя. */
export function draftContent(call: ToolCall, fullPath: string): string | null {
  if (call.name === "write_file") {
    return typeof call.arguments.content === "string" ? call.arguments.content : null;
  }
  if (call.name === "edit_file") {
    const oldStr = typeof call.arguments.old === "string" ? call.arguments.old : "";
    const newStr = typeof call.arguments.new === "string" ? call.arguments.new : "";
    if (!oldStr || !existsSync(fullPath)) return null;
    try {
      return applyExact(readFileSync(fullPath, "utf-8"), oldStr, newStr);
    } catch {
      return null;
    }
  }
  if (call.name === "patch_file") {
    if (!existsSync(fullPath)) return null;
    const edits = call.arguments.edits;
    if (!Array.isArray(edits) || edits.length === 0) return null;
    try {
      let next = readFileSync(fullPath, "utf-8");
      for (const edit of edits) {
        const e = edit as { old?: unknown; new?: unknown };
        if (typeof e?.old !== "string" || typeof e?.new !== "string") return null;
        const updated = applyExact(next, e.old, e.new);
        if (updated === null) return null;
        next = updated;
      }
      return next;
    } catch {
      return null;
    }
  }
  if (call.name === "append_file") {
    if (call.arguments.final !== true) return null;
    if (typeof call.arguments.content !== "string") return null;
    let base = "";
    if (existsSync(fullPath)) {
      try {
        base = readFileSync(fullPath, "utf-8");
      } catch {
        return null;
      }
    }
    return base + call.arguments.content;
  }
  return null;
}
