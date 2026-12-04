// One place to own pending animation callbacks; kept out of the game loop so
// index.ts stays under the repository's 300-line ceiling.
export function schedule(timers: number[], fn: () => void, ms: number): void {
  timers.push(window.setTimeout(fn, ms));
}

export function clearTimers(timers: number[]): void {
  for (const id of timers) window.clearTimeout(id);
  timers.length = 0;
}
