// Оценка размера и сильной доли по акцентам уже найденных ударов.
//
// Идея та же, что в libsonare.estimateMeter и эвристиках downbeat-детекторов
// (FastLED, «каждая N-я доля») и в DBN madmom: сильная доля — та позиция в баре,
// где акцент стабильно выше остальных. Перебираем размер 2/3/4 и фазу бара,
// считаем контраст «в долях бара» против «вне них»; уверенность — отрыв
// победителя от второго кандидата. Низкие частоты (бочка) весят больше:
// именно они чаще всего отличают первую долю от третьей.

export interface MeterEstimate {
  /** Долей в баре: 2, 3 или 4 (фолбэк — 4). */
  beatsPerBar: number;
  /** Индекс удара внутри бара, который считается сильным (0..beatsPerBar-1). */
  offset: number;
  /** 0..1: насколько победитель оторвался от второго кандидата. */
  confidence: number;
}

/** Меньше восьми долей — размер не оцениваем (как libsonare: не ищем). */
export const MIN_METER_BEATS = 8;

function zScores(values: number[]): number[] {
  const n = values.length;
  if (!n) return [];
  const mean = values.reduce((s, v) => s + v, 0) / n;
  const sd = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / n) || 1;
  return values.map((v) => (v - mean) / sd);
}

function loudest(accent: number[], bass: number[]): number {
  let best = 0;
  for (let i = 1; i < accent.length; i++) {
    if (accent[i] + 2 * (bass[i] ?? 0) > accent[best] + 2 * (bass[best] ?? 0)) best = i;
  }
  return best;
}

/**
 * `accent` — полный спектральный акцент каждого удара, `bass` — низкочастотный.
 * Возвращает размер и позицию сильной доли; `confidence` 0 — оценка не искалась
 * или кандидаты не разошлись (тогда `beatsPerBar` = 4, `offset` = самый громкий удар).
 */
export function estimateMeter(accent: number[], bass: number[]): MeterEstimate {
  const n = Math.min(accent.length, bass.length);
  const fallback = (): MeterEstimate => ({
    beatsPerBar: 4,
    offset: n ? loudest(accent, bass) % 4 : 0,
    confidence: 0,
  });
  if (n < MIN_METER_BEATS) return fallback();

  const full = zScores(accent.slice(0, n));
  const low = zScores(bass.slice(0, n));
  const mix = full.map((v, i) => v + 2 * low[i]);

  let bestMeter = 4;
  let bestOffset = 0;
  let bestScore = -Infinity;
  let second = -Infinity;

  for (const meter of [4, 3, 2]) {
    if (n < meter * 2) continue;
    for (let offset = 0; offset < meter; offset++) {
      let inSum = 0;
      let inCount = 0;
      let outSum = 0;
      let outCount = 0;
      for (let k = 0; k < n; k++) {
        if (k % meter === offset) {
          inSum += mix[k];
          inCount++;
        } else {
          outSum += mix[k];
          outCount++;
        }
      }
      const score = inSum / inCount - (outCount ? outSum / outCount : 0);
      if (score > bestScore) {
        second = bestScore;
        bestScore = score;
        bestMeter = meter;
        bestOffset = offset;
      } else if (score > second) {
        second = score;
      }
    }
  }

  const margin = bestScore - (second === -Infinity ? 0 : second);
  const confidence = Math.max(0, Math.min(1, margin / 1.2));
  // Слабый отрыв — не выдумываем бар: остаёмся на четвёрке с самым громким ударом.
  if (confidence < 0.25) return fallback();
  return { beatsPerBar: bestMeter, offset: bestOffset, confidence };
}
