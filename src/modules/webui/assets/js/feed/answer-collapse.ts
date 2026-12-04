// When a turn carries plugin UI blocks, the widget already shows the data the
// model repeats in prose. Hide that final answer by default behind one dim
// toggle; the text stays in the DOM (copy/markdown/replay) and is only hidden
// visually until the reader opens it.
import { el } from "../dom.js";
import { t } from "../i18n.js";

function label(open: boolean): string {
  return "↳ " + t(open ? "web.ui.hide_answer" : "web.ui.show_answer");
}

/**
 * Put a compact toggle directly before `answer` and collapse the answer.
 * Only `.ans-more` is used (not `.ublock-more`): the block toggle keeps its own
 * selectors untouched. Inline styles mirror `.ublock-more` so styles.css needs
 * no change; a future `.ans-more` rule can replace them. The answer keeps its
 * `.md` class and feed position — only `display` changes.
 */
export function collapseAnswer(answer: HTMLElement): HTMLButtonElement | null {
  const parent = answer.parentElement;
  if (!parent || answer.previousElementSibling?.classList.contains("ans-more")) return null;
  const btn = el("button", "ans-more") as HTMLButtonElement;
  btn.type = "button";
  btn.style.cssText =
    "display:block;border:0;background:none;color:var(--dim-b);font:inherit;" +
    "font-size:12px;cursor:pointer;padding:2px 0;margin:2px 0 4px;";

  let open = false;
  function setOpen(next: boolean): void {
    open = next;
    answer.style.display = next ? "" : "none";
    btn.setAttribute("aria-expanded", next ? "true" : "false");
    btn.textContent = label(next);
  }
  btn.addEventListener("click", () => setOpen(!open));
  parent.insertBefore(btn, answer);
  setOpen(false);
  return btn;
}
