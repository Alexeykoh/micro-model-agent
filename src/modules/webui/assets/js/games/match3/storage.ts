// Best score persistence. The board and current run live in module state; only
// the historical best survives a reload — no server and no config involvement.
const BEST_KEY = "mma-match3-best";

export function loadBest(): number {
  try {
    const raw = localStorage.getItem(BEST_KEY);
    if (raw === null) return 0;
    const n = Number(raw);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch {
    // Storage may be blocked; the best score is a game extra, not a dependency.
    return 0;
  }
}

export function saveBest(value: number): void {
  try {
    localStorage.setItem(BEST_KEY, String(value));
  } catch {
    // Private mode: skip persistence, keep playing.
  }
}
