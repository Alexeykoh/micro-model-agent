// One dim line that reveals/hides the plugin UI blocks left over from a turn.
// No global state: the open flag lives in aria-expanded on the button.
import { el } from "../dom.js";
import { pluralCount, t } from "../i18n.js";

export interface UiBlockToggle {
  toggle: HTMLButtonElement;
  rest: HTMLElement;
  setCount(count: number): void;
  setOpen(open: boolean): void;
  isOpen(): boolean;
}

function label(count: number, open: boolean): string {
  return (
    "↳ " +
    pluralCount("web.ui.more_blocks", count) +
    " · " +
    t(open ? "web.action.hide" : "web.action.show")
  );
}

/** Updates the counter without changing the current open/closed state. */
export function setUiBlockToggleCount(toggle: HTMLElement, rest: HTMLElement, count: number): void {
  if (count <= 0) {
    toggle.remove();
    rest.remove();
    return;
  }
  toggle.dataset.count = String(count);
  const open = toggle.getAttribute("aria-expanded") === "true";
  toggle.textContent = label(count, open);
}

export function createUiBlockToggle(count: number): UiBlockToggle {
  const toggle = el("button", "ublock-more") as HTMLButtonElement;
  toggle.type = "button";
  toggle.dataset.count = String(count);
  const rest = el("div", "ublock-rest hidden");

  function setOpen(open: boolean): void {
    toggle.setAttribute("aria-expanded", open ? "true" : "false");
    rest.classList.toggle("hidden", !open);
    toggle.textContent = label(Number(toggle.dataset.count || 0), open);
  }

  toggle.addEventListener("click", () => setOpen(!(toggle.getAttribute("aria-expanded") === "true")));
  setOpen(false);

  return {
    toggle,
    rest,
    setOpen,
    isOpen: () => toggle.getAttribute("aria-expanded") === "true",
    setCount(next: number) {
      setUiBlockToggleCount(toggle, rest, next);
    },
  };
}
