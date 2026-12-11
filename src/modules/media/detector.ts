// Чистые функции детектора системной музыки — без обращений к ОС.
export interface MediaSnapshot {
  playing: boolean;
  source: "mpris" | "winrt" | "mediaplayer" | "capture" | "unavailable";
  title?: string;
  artist?: string;
  /** Нормализованный темп трека; производное поле, в `shouldEmit` не участвует. */
  bpm?: number;
}

/** Событие шлётся только при изменении playing или метаданных. */
export function shouldEmit(next: MediaSnapshot, prev: MediaSnapshot | null): boolean {
  if (!prev) return true;
  return next.playing !== prev.playing || next.title !== prev.title || next.artist !== prev.artist;
}

/** Склеивает быстрые pause/play при смене трека (окно 150 мс). */
export function debounce(
  next: MediaSnapshot,
  pending: MediaSnapshot | null,
  nowMs: number,
  lastMs: number,
): MediaSnapshot | null {
  if (!pending) return next;
  return nowMs - lastMs >= 150 ? next : pending;
}
