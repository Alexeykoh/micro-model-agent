/**
 * Видимый модели бюджет файловых операций: предупреждение заранее, а не только
 * `[SECURITY BLOCKED]` после 100-й правки (сессия ses_mwmeoln9: 6 блокировок).
 *
 * Единая точка — `finalizeToolResult` для подсказки и `ToolExecutor.execute`
 * для лимита/счётчика fs-write тулов, которые не ведут счёт сами.
 */
import { t } from "../i18n/index";
import { getSessionSecurityConfig } from "../modules/security/session-isolation";
import type { ToolContext, ToolCall, ToolResult } from "./types";
import type { RegisteredTool } from "./registry";
import { isWritableTool } from "./path-enforcement";

/** За сколько операций до лимита показывать остаток. */
export const FILE_OPS_WARN_REMAINING = 10;

/** Тулы, которые сами проверяют `maxFileOperations` и инкрементируют счётчик. */
const SELF_MANAGED_FILE_TOOLS = new Set([
  "write_file",
  "append_file",
  "edit_file",
  "patch_file",
  "delete_file",
  "move_file",
  "create_dir",
]);

/** Тулы, расходующие бюджет (для подсказки модели). */
const FILE_TOOLS = new Set([
  ...SELF_MANAGED_FILE_TOOLS,
  "download_file",
  "restore_file",
]);

/** Пишущий тул, чей бюджет ведёт исполнитель (не сам хендлер). */
function executorManaged(tool: RegisteredTool): boolean {
  if (SELF_MANAGED_FILE_TOOLS.has(tool.name)) return false;
  return isWritableTool(tool.security);
}

function maxOps(ctx: ToolContext): number {
  const securityConfig = ctx.sessionContext
    ? getSessionSecurityConfig(ctx.config, ctx.sessionContext)
    : ctx.config.security;
  return securityConfig?.maxFileOperations ?? 100;
}

export function fileOpsBudgetNote(ctx: ToolContext, call: ToolCall): string {
  if (!FILE_TOOLS.has(call.name)) return "";
  const max = maxOps(ctx);
  const used = ctx.fileOperationsCount ?? 0;
  const remaining = max - used;
  if (remaining > FILE_OPS_WARN_REMAINING || remaining < 0) return "";
  return t("tool.file_ops_budget", { remaining: String(remaining), max: String(max) });
}

/**
 * Лимит для fs-write тулов без собственного счётчика (`download_file`,
 * `restore_file`, будущие): иначе `maxFileOperations` обходится.
 * @returns блок или `null`.
 */
export function enforceFileOpsBudget(
  ctx: ToolContext,
  tool: RegisteredTool,
  call: ToolCall,
): ToolResult | null {
  if (!executorManaged(tool)) return null;
  const max = maxOps(ctx);
  if ((ctx.fileOperationsCount ?? 0) < max) return null;
  return {
    success: false,
    blocked: true,
    output: `[SECURITY BLOCKED] Maximum file operations (${max}) exceeded`,
    toolCallId: call.id,
  };
}

/** Учесть успешную операцию executor-managed тула. */
export function consumeFileOperation(
  ctx: ToolContext,
  tool: RegisteredTool,
  success: boolean,
): void {
  if (!success || !executorManaged(tool)) return;
  ctx.fileOperationsCount = (ctx.fileOperationsCount ?? 0) + 1;
}

/**
 * Сброс бюджета файловых операций на границе хода. Счётчик живёт на
 * ToolContext сессии (раннер/REPL), поэтому без сброса после 100 правок
 * файловые тулы блокируются до нового чата. Сабагент получает `toolCtx`
 * `undefined` — сброс не трогает родителя посреди хода.
 */
export function resetTurnFileOperations(ctx: ToolContext | undefined): void {
  if (ctx) ctx.fileOperationsCount = 0;
}
