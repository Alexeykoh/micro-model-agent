/**
 * Пост-обработка результата тула: DLP-теги, taint субагента, admission,
 * логирование. Часть `ToolExecutor.execute()`, порядок шагов — контракт.
 */
import type { ToolContext, ToolResult, ToolCall } from "./types";
import type { RegisteredTool } from "./registry";
import {
  tagBlockedFileContent,
  tagShellFileContent,
  tagUndeclaredPluginRead,
} from "./file-content-tag";
import { admitFromContext } from "./admission";
import { markDestructiveTouched } from "./destructive-scope";
import { fileOpsBudgetNote } from "./file-ops-budget";

/** DLP + taint + admission: то, что видит модель и контекст. */
export function finalizeToolResult(
  ctx: ToolContext,
  tool: RegisteredTool,
  call: ToolCall,
  result: ToolResult,
): ToolResult {
  if (result.success) markDestructiveTouched(ctx, tool.name, call);
  // DLP §4.8: результат по пути из `providerBlockGlobs` тегируется
  // `file-content`; egress-guard решит, отдавать его (локально) или резать.
  let out = tagBlockedFileContent(tool, call, result, ctx);
  // `bash`: путь в самой команде (§4.8) — тоже источник file-content.
  out = tagShellFileContent(tool, call, out, ctx);
  // Плагин с fs:read без pathArgs: путь неизвестен — метим весь вывод.
  out = tagUndeclaredPluginRead(tool, out, ctx);
  // Субагент: его ответ производен от защищённых файлов дочернего контекста.
  if (out.taint) ctx.contextManager?.markNextToolTainted?.();

  // Admission (OO-1/OO-7): результат больше admitMaxTokens не входит в
  // контекст дословно — спилл + дескриптор. Одна точка для всех тулов;
  // хендлер политику не реализует. Мемо сохраняет уже admitted результат.
  const admitted = admitFromContext(out, ctx, call);
  // Остаток бюджета файловых операций — до блокировки, а не после неё.
  const budgetNote = fileOpsBudgetNote(ctx, call);
  if (!budgetNote) return admitted;
  return { ...admitted, output: `${admitted.output ?? ""}\n${budgetNote}` };
}

/** Запись вызова в лог сессии/приложения (после post-хуков). */
export function logToolResult(ctx: ToolContext, call: ToolCall, result: ToolResult): void {
  ctx.logger.logToolCall(
    call.name,
    JSON.stringify(call.arguments)?.slice(0, 200) ?? "",
    result.success ? "OK" : `FAIL: ${result.output?.slice(0, 200)}`,
  );
  ctx.logger.logToolOutput(call.name, result.output ?? "", result.success ? 0 : 1);
  ctx.logger.debug(`Tool ${call.name}: ${result.success ? "OK" : "FAIL"}`);
}
