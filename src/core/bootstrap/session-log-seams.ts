/**
 * Записи сессионного журнала, общие для поверхностей (main/runner). Вынесено,
 * чтобы `tool-context` и `session-runner-scope` не дублировали форму записи
 * (правило 6) и не росли сверх потолка.
 */
import type { SessionManager } from "../../modules/session/index";

/** `context_edit` — экспериментальное редактирование контекста (INV-13). */
export function appendContextEdit(
  sessionManager: SessionManager,
  event: string,
  detail: string,
  iteration?: number,
): void {
  sessionManager.appendLog({
    ts: new Date().toISOString(),
    type: "context_edit",
    source: "core",
    module: "core",
    tool: event,
    content: detail,
    experimental: true,
    ...(iteration !== undefined ? { iteration } : {}),
  } as never);
}
