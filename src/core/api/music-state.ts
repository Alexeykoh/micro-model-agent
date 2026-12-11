// Последнее известное состояние системного звука — общий канал между
// детектором (модуль media) и веб-поверхностью (SSE-приветствие).
export interface MusicState {
  playing: boolean;
  /** Темп по звуку; null — ритма не слышно или детектор не сработал. */
  bpm: number | null;
  /** Мс с последнего удара на момент публикации; клиент ставит по ней фазу. */
  phaseMs: number;
  /** Долей в баре. */
  beatsPerBar: number;
  /** Мс до следующей сильной доли на момент публикации. */
  downbeatMs: number;
  /** 0..1: уверенность в найденном баре. */
  meterConfidence: number;
}

let state: MusicState = {
  playing: false, bpm: null, phaseMs: 0, beatsPerBar: 4, downbeatMs: 0, meterConfidence: 0,
};
const listeners = new Set<(next: MusicState) => void>();

/** Патч состояния: `undefined` в поле значит «не менять». */
export function setMusicState(patch: Partial<MusicState>): void {
  const next: MusicState = {
    playing: patch.playing ?? state.playing,
    bpm: patch.bpm !== undefined ? patch.bpm : state.bpm,
    phaseMs: patch.phaseMs !== undefined ? patch.phaseMs : state.phaseMs,
    beatsPerBar: patch.beatsPerBar !== undefined ? patch.beatsPerBar : state.beatsPerBar,
    downbeatMs: patch.downbeatMs !== undefined ? patch.downbeatMs : state.downbeatMs,
    meterConfidence: patch.meterConfidence !== undefined ? patch.meterConfidence : state.meterConfidence,
  };
  if (
    next.playing === state.playing &&
    next.bpm === state.bpm &&
    next.phaseMs === state.phaseMs &&
    next.beatsPerBar === state.beatsPerBar &&
    next.downbeatMs === state.downbeatMs &&
    next.meterConfidence === state.meterConfidence
  ) return;
  state = next;
  for (const cb of listeners) cb(state);
}

export function onMusicChange(cb: (next: MusicState) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function getMusicState(): MusicState {
  return state;
}
