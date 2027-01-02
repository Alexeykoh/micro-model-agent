/**
 * RCV-1: единая классификация детерминированных ошибок ввода/политики.
 *
 * Такие ответы не означают, что тул сломан: модель передала неверные аргументы
 * (запрещённый оператор, несуществующий id, план без обязательных файлов).
 * Они уже несут actionable-подсказку и не должны отключать тул или питать
 * stall-терминал — иначе модель теряет способ выполнить задачу.
 */
import { WIDE_SCAN_BLOCKED_CODE } from "../../tools/tool-result";
import type { ToolResult } from "../../tools/types";

const VALIDATION_MARKERS = [
  "[SECURITY BLOCKED]",
  "Process not found:",
  "does not cover files required",
] as const;

export function isValidationFailure(result: ToolResult): boolean {
  if (result.blocked || result.errorMeta?.retryable === false) return true;
  const output = String(result.output ?? "");
  return VALIDATION_MARKERS.some((marker) => output.includes(marker));
}

/**
 * Policy-блок guard'а (широкий скан): редирект с подсказкой, а не ошибка
 * тула — не копит consecutive failures, stuck/error_loop и память ошибок.
 */
export function isPolicyBlock(result: ToolResult): boolean {
  return result.errorMeta?.code === WIDE_SCAN_BLOCKED_CODE;
}

/** Hard read-only guard — порядковый nudge, а не проваленное действие. */
export function isReadOnlyGuardBlock(_callName: string, result: ToolResult): boolean {
  const reason = String(result.data?.reason ?? "");
  return result.blocked === true &&
    result.data?.pluginBlockedBy === "execution" &&
    /read-only/i.test(reason);
}
