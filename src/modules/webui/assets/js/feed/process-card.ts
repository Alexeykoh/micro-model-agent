// Clickable row for a background process started by the bash tool: the process
// id in `tool_end.output` becomes a button that opens the live output popup
// (`process-view.ts`). Rendered once per unique id, only for the live feed —
// history (`/history`) does not carry tool output, so the Processes tab is the
// place to reach an older process.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { openProcessView } from "../process-view.js";
import { appendTo } from "./core.js";

/** `proc_<time36>_<seq36>`; старые `proc_<digits>_<n>` тоже валидны. */
const PROC_ID_RE = /\bproc_[a-z0-9]+_[a-z0-9]+\b/gi;
const MAX_CARDS = 3;

/** Уникальные id процессов в порядке появления. */
export function processIdsIn(output: unknown): string[] {
  if (typeof output !== "string" || !output) return [];
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const match of output.matchAll(PROC_ID_RE)) {
    const id = match[0];
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return ids;
}

function card(id: string, sessionId: string, command: string): HTMLElement {
  const row = el("button", "procrow");
  row.type = "button";
  row.appendChild(el("span", "g", "◇"));
  row.appendChild(el("span", "lab", t("web.process.card")));
  row.appendChild(el("span", "cmd", command || id));
  row.appendChild(el("span", "open", t("web.process.card_open")));
  row.title = id + (command ? " · " + command : "");
  row.addEventListener("click", () => openProcessView(id, sessionId));
  return row;
}

/** Добавляет в ленту карточки процессов, найденных в выводе bash. */
export function appendProcessCards(
  feed: HTMLElement | null,
  sessionId: unknown,
  output: unknown,
  command: unknown,
): void {
  if (!feed || typeof sessionId !== "string" || !sessionId) return;
  const cmd = typeof command === "string" ? command : "";
  for (const id of processIdsIn(output).slice(0, MAX_CARDS)) {
    appendTo(feed, card(id, sessionId, cmd));
  }
}
