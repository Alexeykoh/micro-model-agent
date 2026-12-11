// Восстановление содержимого черновика для pre-write проверки (вынесено из
// write-check.ts по правилу 6 AGENTS).
import { existsSync, readFileSync } from "fs";
import type { ToolCall } from "../../tools/types";

/** Текст, который тул собирается записать; null — если восстановить нельзя. */
export function draftContent(call: ToolCall, fullPath: string): string | null {
  if (call.name === "write_file") {
    return typeof call.arguments.content === "string" ? call.arguments.content : null;
  }
  const oldStr = typeof call.arguments.old === "string" ? call.arguments.old : "";
  const newStr = typeof call.arguments.new === "string" ? call.arguments.new : "";
  if (!oldStr || !existsSync(fullPath)) return null;
  try {
    const current = readFileSync(fullPath, "utf-8");
    const norm = current.replace(/\r\n/g, "\n");
    const idx = norm.indexOf(oldStr.replace(/\r\n/g, "\n"));
    if (idx === -1) return null;
    return norm.slice(0, idx) + newStr + norm.slice(idx + oldStr.replace(/\r\n/g, "\n").length);
  } catch {
    return null;
  }
}
