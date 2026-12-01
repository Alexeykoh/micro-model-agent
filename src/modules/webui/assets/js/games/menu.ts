// Modal picker shown when the composer mascot is clicked. It reads the game
// registry, so adding a game module is the only step needed to list it here.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import { listGames } from "./registry.js";

let root: HTMLDivElement | null = null;
let open = false;
let returnFocus: HTMLElement | null = null;

function focusables(): HTMLElement[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>("button:not([disabled])")];
}

function onKey(e: KeyboardEvent): void {
  if (!open || !root) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    closeGamesMenu();
    return;
  }
  if (e.key !== "Tab") return;
  const items = focusables();
  if (!items.length) return;
  const first = items[0] as HTMLElement;
  const last = items[items.length - 1] as HTMLElement;
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}

function build(): HTMLDivElement {
  const box = el("div", "game-overlay games-overlay") as HTMLDivElement;
  box.hidden = true;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-labelledby", "gamesTitle");

  const panel = el("div", "game-box games-box");
  const top = el("div", "game-top");
  const title = el("span", "game-title", t("web.games.title"));
  title.id = "gamesTitle";
  const close = el("button", "game-close") as HTMLButtonElement;
  close.type = "button";
  close.appendChild(icon("x"));
  close.title = t("web.games.close");
  close.setAttribute("aria-label", t("web.games.close"));
  close.addEventListener("click", () => closeGamesMenu());
  top.append(title, close);

  const grid = el("div", "games-grid");
  for (const game of listGames()) {
    const card = el("button", "game-card") as HTMLButtonElement;
    card.type = "button";
    card.dataset.game = game.id;
    const badge = el("span", "game-card-icon");
    badge.appendChild(icon(game.icon));
    const body = el("span", "game-card-body");
    body.appendChild(el("span", "game-card-title", t(game.titleKey)));
    body.appendChild(el("span", "game-card-hint", t(game.hintKey)));
    card.append(badge, body);
    card.addEventListener("click", () => {
      closeGamesMenu();
      game.open();
    });
    grid.appendChild(card);
  }

  panel.append(top, grid);
  box.appendChild(panel);
  box.addEventListener("click", (e: MouseEvent) => {
    if (e.target === box) closeGamesMenu();
  });
  document.body.appendChild(box);
  return box;
}

function applyI18n(): void {
  if (!root) return;
  const title = root.querySelector<HTMLElement>("#gamesTitle");
  if (title) title.textContent = t("web.games.title");
  const close = root.querySelector<HTMLElement>(".game-close");
  if (close) {
    close.title = t("web.games.close");
    close.setAttribute("aria-label", t("web.games.close"));
  }
  for (const card of root.querySelectorAll<HTMLElement>(".game-card")) {
    const game = listGames().find((g) => g.id === card.dataset.game);
    if (!game) continue;
    const name = card.querySelector<HTMLElement>(".game-card-title");
    const hint = card.querySelector<HTMLElement>(".game-card-hint");
    if (name) name.textContent = t(game.titleKey);
    if (hint) hint.textContent = t(game.hintKey);
  }
}

/** Opens the picker; games must already be registered. */
export function openGamesMenu(): void {
  if (!root) {
    root = build();
    document.addEventListener("keydown", onKey, true);
  }
  applyI18n();
  if (open) {
    focusables()[0]?.focus();
    return;
  }
  returnFocus = document.activeElement as HTMLElement | null;
  open = true;
  root.hidden = false;
  root.classList.add("open");
  focusables()[1]?.focus();
}

export function closeGamesMenu(): void {
  if (!open || !root) return;
  open = false;
  root.classList.remove("open");
  root.hidden = true;
  if (returnFocus && returnFocus.focus) returnFocus.focus();
  returnFocus = null;
}
