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
import { collectStringArgs, containsDlpMask } from "../modules/security/dlp-mask";

const MUTATING_FILE_TOOLS = new Set(["write_file", "edit_file", "append_file"]);

/** Отказ, если аргументы записи содержат маску; иначе null. */
export function enforceNoDlpMaskInArgs(tool: ToolDefinition, call: ToolCall): ToolResult | null {
  if (!MUTATING_FILE_TOOLS.has(tool.name)) return null;
  if (!collectStringArgs(call.arguments).some(containsDlpMask)) return null;
  return { success: false, output: t("exec.dlp_mask_in_args", { tool: tool.name }) };
}
