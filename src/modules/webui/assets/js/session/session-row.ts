// One row of the sessions dropdown (name, pin, delete). Extracted from
// `sessions-menu.ts` (rule 6: files ≤300 lines); the menu owns the list and
// passes the actions in, so there is no import back into the menu.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import { session } from "../store.js";
import type { Dict } from "../core/store/types.js";
import { relTime } from "../format.js";
import { pinnedSessionIds } from "./pins.js";

export interface SessionRowActions {
  open(id: string, name: string): void;
  togglePin(id: string): void;
  remove(id: string, name: string): void;
}

export function sessionRow(s: Dict, isActive: boolean, actions: SessionRowActions): HTMLElement {
  const id = String(s.id);
  // A turn may run in a session that is not the active tab (queued background
  // work, a second tab, or a run started via API). The history list used to
  // mark only the active session, so a running one looked idle.
  const running = (session.runningSessionIds || []).includes(id);
  const row = el("div", "si si-row" + (isActive ? " on" : "") + (running ? " running" : ""));
  const isPinned = pinnedSessionIds().has(id);
  if (isPinned) row.classList.add("pinned");
  const name = s.name || id;
  const runningLabel = t("web.sessions.running");
  const main = el("button", "dd-row-main");
  main.type = "button";
  main.setAttribute("aria-label", running ? `${name} — ${runningLabel}` : name);
  if (running) {
    const dot = el("span", "run-dot");
    dot.title = runningLabel;
    dot.setAttribute("aria-hidden", "true");
    main.appendChild(dot);
  }
  main.appendChild(el("span", "id", id));
  main.appendChild(el("span", "name", name));
  main.appendChild(el("span", "meta", relTime(s.updatedAt)));
  main.addEventListener("click", () => actions.open(id, name));
  row.appendChild(main);
  // U14: pin keeps a session above the always-growing `recent` list.
  const pin = el("button", "pin-btn" + (isPinned ? " on" : ""), isPinned ? "★" : "☆");
  pin.type = "button";
  const pinLabel = t(isPinned ? "web.sessions.unpin" : "web.sessions.pin");
  pin.title = pinLabel;
  pin.setAttribute("aria-label", pinLabel + ": " + name);
  pin.setAttribute("aria-pressed", isPinned ? "true" : "false");
  pin.addEventListener("click", (e) => {
    e.stopPropagation();
    actions.togglePin(id);
  });
  row.appendChild(pin);
  // The active session can't be removed server-side (409), so it has no
  // delete control at all.
  if (!isActive) {
    const del = el("button", "del-btn");
    del.type = "button";
    del.appendChild(icon("trash"));
    const label = t("web.sessions.delete");
    del.title = label;
    del.setAttribute("aria-label", label + ": " + name);
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      actions.remove(id, name);
    });
    row.appendChild(del);
  }
  return row;
}
