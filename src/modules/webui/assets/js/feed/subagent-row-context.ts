// Дорисовывает заполнение контекста в строке прогона (`ctx 39%`).
// Вынесено из `subagent.ts` (правило 6: файл на лимите 300 строк).
import { el } from "../dom.js";
import { tabs as tabState } from "../store.js";
import type { Dict } from "../core/store/types.js";
import { buf, contextLeftText, contextRowText } from "./subagent-buffer.js";

/** Узел один, текст обновляется на месте — строка переживает много событий. */
export function updateRowContext(runId: string): void {
  const meta = buf(runId).meta;
  const sessionId = String(meta.parentSessionId || "");
  if (!sessionId) return;
  const tab = tabState.tabs.find((x) => x.id === sessionId);
  const row = tab?.feed?.querySelector?.(`[data-run-id="${runId}"]`) as HTMLElement | null;
  if (!row) return;
  const text = contextRowText(meta);
  if (!text) return;
  let span = row.querySelector(".ctx") as HTMLElement | null;
  if (!span) {
    span = el("span", "ctx");
    const status = row.querySelector(".ok");
    row.insertBefore(span, status ?? null);
  }
  span.textContent = text;
  span.title = contextLeftText(meta);
}
