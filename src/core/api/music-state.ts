// Последнее известное состояние системной музыки — общий канал между
// детектором (модуль media) и веб-поверхностью (SSE-приветствие).
let playing = false;
const listeners = new Set<(next: boolean) => void>();

export function setMusicPlaying(next: boolean): void {
  if (playing === next) return;
  playing = next;
  for (const cb of listeners) cb(next);
}

export function onMusicChange(cb: (next: boolean) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getMusicPlaying(): boolean {
  return playing;
}
