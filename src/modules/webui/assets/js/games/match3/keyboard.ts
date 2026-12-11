// Keyboard control for match-3, kept out of the turn loop so index.ts stays
// under the repository's 300-line ceiling.
import { arrowStep, focusables } from "./input.js";
import { SIZE, type Coord } from "./logic/types.js";
import type { Match3View } from "./view.js";

export interface Match3KeyHandlers {
  onEscape: () => void;
  onPick: (at: Coord) => void;
  getCursor: () => Coord;
  setCursor: (at: Coord) => void;
}

export function createMatch3KeyHandler(view: Match3View, handlers: Match3KeyHandlers): (e: KeyboardEvent) => void {
  return (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      handlers.onEscape();
      return;
    }
    if (e.key === "Tab") {
      const items = focusables(view.root);
      const first = items[0] as HTMLElement | undefined;
      const last = items[items.length - 1] as HTMLElement | undefined;
      if (!first || !last) return;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
      return;
    }
    if (document.activeElement !== view.canvas) return;
    const step = arrowStep(e.key);
    if (step) {
      e.preventDefault();
      const cursor = handlers.getCursor();
      handlers.setCursor({
        r: Math.min(SIZE - 1, Math.max(0, cursor.r + step.r)),
        c: Math.min(SIZE - 1, Math.max(0, cursor.c + step.c)),
      });
      return;
    }
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      if (!e.repeat) handlers.onPick(handlers.getCursor());
    }
  };
}
