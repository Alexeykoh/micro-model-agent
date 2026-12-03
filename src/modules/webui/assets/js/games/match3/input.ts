// Small input helpers, split out to keep the game loop under the 300-line gate.
import { inBounds, SIZE, type Coord } from "./logic/types.js";

export function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>("button:not([disabled])")];
}

export function cellAt(canvas: HTMLCanvasElement, e: PointerEvent): Coord | null {
  const rect = canvas.getBoundingClientRect();
  const c = Math.floor(((e.clientX - rect.left) / rect.width) * SIZE);
  const r = Math.floor(((e.clientY - rect.top) / rect.height) * SIZE);
  return inBounds(r, c) ? { r, c } : null;
}

export function arrowStep(key: string): Coord | null {
  if (key === "ArrowLeft") return { r: 0, c: -1 };
  if (key === "ArrowRight") return { r: 0, c: 1 };
  if (key === "ArrowUp") return { r: -1, c: 0 };
  if (key === "ArrowDown") return { r: 1, c: 0 };
  return null;
}
