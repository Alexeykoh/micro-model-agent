/**
 * Запрет писать DLP-маску в файл как значение.
 *
 * Маска (`[REDACTED]`/`[SECRET]`) — скрытое значение, а не данные. Модель,
 * увидев её в выводе, иногда «исправляет» файл, записывая маску обратно:
 * в ses_mxnd03w6 `.env` остался `AUTH_TOKEN=[REDACTED]`, контейнер падал с
 * INVALID_AUTH_TOKEN. Точка enforcement — ToolExecutor (INV-9).
 */
import type { ToolCall, ToolDefinition, ToolResult } from "./types";
import { t } from "../i18n/index";
import { containsDlpMask } from "../modules/security/dlp-mask";

const MUTATING_FILE_TOOLS = new Set(["write_file", "edit_file", "append_file", "patch_file"]);

/** Строки, которые реально попадут в файл (old-якорь не пишется). */
function writtenStrings(toolName: string, args: Record<string, unknown>): string[] {
  if (toolName === "patch_file") {
    const edits = Array.isArray(args.edits) ? args.edits : [];
    return edits.flatMap((e) => {
      if (!e || typeof e !== "object") return [];
      const value = (e as Record<string, unknown>).new;
      return typeof value === "string" ? [value] : [];
    });
  }
  const fields: Record<string, string[]> = {
    write_file: ["content"],
    append_file: ["content"],
    edit_file: ["new", "new_string"],
  };
  const names = fields[toolName] ?? ["content", "new"];
  return names.flatMap((name) => {
    const value = args[name];
    return typeof value === "string" ? [value] : [];
  });
}

/** Отказ, если записываемые аргументы содержат маску; иначе null. */
export function enforceNoDlpMaskInArgs(tool: ToolDefinition, call: ToolCall): ToolResult | null {
  if (!MUTATING_FILE_TOOLS.has(tool.name)) return null;
  if (!writtenStrings(tool.name, call.arguments).some(containsDlpMask)) return null;
  return { success: false, output: t("exec.dlp_mask_in_args", { tool: tool.name }) };
}
