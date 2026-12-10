// Чистый детектор ритма по PCM: спектральный поток → нормированная
// автокорреляция → BPM, фаза и бар. Без зависимостей и без обращений к ОС,
// поэтому гоняется в тестах на синтетических клик-треках.
import { estimateMeter } from "./meter.js";
import { FRAME, HOP, beatEnvelopes } from "./envelopes.js";

export { FRAME, HOP } from "./envelopes.js";

export interface BeatEstimate {
  bpm: number;
  /** 0..1: насколько ритм выражен (пик над медианой коррелограммы). */
  confidence: number;
  /** Мс с последнего удара на момент конца окна, в пределах периода. */
  phaseMs: number;
  /** RMS всего окна, 0..1. */
  level: number;
  /** Долей в баре (2..4). */
  beatsPerBar: number;
  /** Мс до следующей сильной доли на момент конца окна. */
  downbeatInMs: number;
  /** 0..1: насколько уверенно найден бар (0 — сильной доли не слышно). */
  meterConfidence: number;
  /** Индекс сильной доли внутри бара. */
  meterOffset: number;
}

export interface BeatOptions {
  minBpm?: number;
  maxBpm?: number;
  minConfidence?: number;
  /** Ниже этой громкости анализ не имеет смысла (тишина). */
  minLevel?: number;
}

/** RMS по кадрам: `hop` отсчётов между кадрами. */
export function frameLevels(samples: Float32Array, frame = FRAME, hop = HOP): Float32Array {
  const count = samples.length < frame ? 0 : Math.floor((samples.length - frame) / hop) + 1;
  const out = new Float32Array(count);
  for (let f = 0; f < count; f++) {
    const at = f * hop;
    let sum = 0;
    for (let i = 0; i < frame; i++) {
      const v = samples[at + i];
      sum += v * v;
    }
    out[f] = Math.sqrt(sum / frame);
  }
  return out;
}

/** RMS последних `seconds` окна — «звучит ли что-то прямо сейчас». */
export function windowLevel(samples: Float32Array, sampleRate: number, seconds = 0.5): number {
  const n = Math.min(samples.length, Math.max(1, Math.round(sampleRate * seconds)));
  const from = samples.length - n;
  let sum = 0;
  for (let i = from; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / n);
}

/**
 * Полуволновое приращение громкости: остаются атаки, а не тянущиеся ноты.
 * Оставлено для тестов/утилит; сам детектор работает по спектральному потоку.
 */
export function onsetEnvelope(levels: Float32Array): Float32Array {
  const out = new Float32Array(levels.length);
  for (let i = 1; i < levels.length; i++) out[i] = Math.max(0, levels[i] - levels[i - 1]);
  const win = 35;
  let acc = 0;
  for (let i = 0; i < out.length; i++) {
    acc += out[i];
    if (i >= win) acc -= out[i - win];
    out[i] = Math.max(0, out[i] - acc / Math.min(i + 1, win));
  }
  return out;
}

/** Оценка ритма по окну PCM. `null` — тишина, шум или ритма не слышно. */
export function estimateBeat(
  samples: Float32Array,
  sampleRate: number,
  o: BeatOptions = {},
): BeatEstimate | null {
  const minBpm = o.minBpm ?? 60;
  const maxBpm = o.maxBpm ?? 200;
  const minConfidence = o.minConfidence ?? 0.3;
  const minLevel = o.minLevel ?? 0.004;

  const level = windowLevel(samples, sampleRate, samples.length / sampleRate);
  if (level < minLevel) return null;

  const fps = sampleRate / HOP;
  const { flux: env, bass } = beatEnvelopes(samples);
  const lagMin = Math.max(2, Math.floor((fps * 60) / maxBpm));
  const lagMax = Math.ceil((fps * 60) / minBpm);
  if (env.length < lagMax * 2 + 8) return null;

  // Корреляция по центрированной огибающей: положительное среднее иначе даёт
  // «ритм» даже на шуме (сравниваются почти одинаковые константы).
  const centered = new Float32Array(env.length);
  let envMean = 0;
  for (let i = 0; i < env.length; i++) envMean += env[i];
  envMean /= env.length;
  for (let i = 0; i < env.length; i++) centered[i] = env[i] - envMean;

  const corr = new Float64Array(lagMax + 1);
  for (let lag = lagMin; lag <= lagMax; lag++) {
    let dot = 0;
    let a = 0;
    let b = 0;
    for (let i = lag; i < centered.length; i++) {
      const x = centered[i];
      const y = centered[i - lag];
      dot += x * y;
      a += x * x;
      b += y * y;
    }
    corr[lag] = dot / Math.sqrt(a * b + 1e-18);
  }

  let best = lagMin;
  let peak = 0;
  const values: number[] = [];
  for (let lag = lagMin; lag <= lagMax; lag++) {
    values.push(corr[lag]);
    if (corr[lag] > peak) {
      peak = corr[lag];
      best = lag;
    }
  }
  if (peak <= 0) return null;

  // Уверенность — контраст пика над медианой коррелограммы: у шума все лаги
  // «немного похожи», у ритма пик торчит над фоном.
  const median = [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const confidence = Math.min(1, Math.max(0, peak - median));
  if (confidence < minConfidence) return null;

  // Октавная поправка: корреляция любит удвоенный период. Если темп вне
  // музыкального диапазона, проверяем вдвое и берём, если связь не пропала.
  const guess = (60 * fps) / best;
  if (guess < 75) {
    const faster = Math.round(best / 2);
    if (faster >= lagMin && corr[faster] >= 0.55 * peak) best = faster;
  } else if (guess > 190) {
    const slower = Math.round(best * 2);
    if (slower <= lagMax && corr[slower] >= 0.55 * peak) best = slower;
  }

  // Параболическое уточнение лага: без него BPM грубый (шаг ~2 у 120).
  const y0 = corr[best - 1] ?? 0;
  const y1 = corr[best];
  const y2 = corr[best + 1] ?? 0;
  const denom = y0 - 2 * y1 + y2;
  const shift = Math.abs(denom) > 1e-12 ? (0.5 * (y0 - y2)) / denom : 0;
  const lag = best + Math.max(-0.5, Math.min(0.5, shift));

  // Фаза — комб-фильтр: сетка с максимальным контрастом «удар vs между».
  const phaseBin = gridAnalysis(env, lag);
  const since = (((env.length - 1 - phaseBin) % lag) + lag) % lag;

  const bpm = Math.round(((60 * fps) / lag) * 10) / 10;
  const meter = meterFromBeats(env, bass, lag, phaseBin, fps);

  return {
    bpm,
    confidence,
    phaseMs: Math.round((since / fps) * 1000),
    level,
    beatsPerBar: meter.beatsPerBar,
    downbeatInMs: meter.downbeatInMs,
    meterConfidence: meter.meterConfidence,
    meterOffset: meter.meterOffset,
  };
}

/** Сила огибающей в точке сетки (с соседом — компенсация окна FFT). */
function gridValue(env: Float32Array, x: number): number {
  const at = Math.round(x);
  return (env[at] ?? 0) + (env[at + 1] ?? 0);
}

/**
 * Комб-фильтр: ищем фазу сетки, где «на ударе» сильнее всего контрастирует с
 * «между ударами». Круговое среднее тут не годится — при сильных офбитах оно
 * уезжает между долями, и фаза каждый тик прыгает на полудолю.
 */
function gridAnalysis(env: Float32Array, lag: number): number {
  const last = env.length - 1;
  const step = Math.max(0.5, lag / 64);
  let bestPhase = 0;
  let best = -Infinity;
  for (let p = 0; p < lag; p += step) {
    let on = 0;
    let onN = 0;
    let off = 0;
    let offN = 0;
    for (let x = p; x <= last; x += lag) {
      on += gridValue(env, x);
      onN++;
    }
    for (let x = p + lag / 2; x <= last; x += lag) {
      off += gridValue(env, x);
      offN++;
    }
    const score = (onN ? on / onN : 0) - (offN ? off / offN : 0);
    if (score > best) {
      best = score;
      bestPhase = p;
    }
  }
  return bestPhase;
}

/**
 * Акценты по долям → размер и сильная доля. Возвращает и «сколько мс до
 * следующей сильной доли» на момент конца окна — фронту этого хватает, чтобы
 * сделать кивок сильнее ровно на первой доле бара.
 */
function meterFromBeats(
  env: Float32Array,
  bass: Float32Array,
  lag: number,
  phase: number,
  fps: number,
): { beatsPerBar: number; downbeatInMs: number; meterConfidence: number; meterOffset: number } {
  const last = env.length - 1;
  const accents: number[] = [];
  const lows: number[] = [];
  for (let k = 0; ; k++) {
    const at = Math.round(phase + k * lag);
    if (at > last) break;
    let a = 0;
    let b = 0;
    for (let i = Math.max(0, at - 1); i <= Math.min(last, at + 1); i++) {
      a += env[i];
      b += bass[i];
    }
    accents.push(a);
    lows.push(b);
  }
  const meter = estimateMeter(accents, lows);
  const beats = accents.length;
  const period = lag / fps;
  const next = beats + ((((meter.offset - beats) % meter.beatsPerBar) + meter.beatsPerBar) % meter.beatsPerBar);
  const beatAt = phase + next * lag;
  const downbeatInMs = Math.max(0, Math.round(((beatAt - last) / fps) * 1000));
  return {
    beatsPerBar: meter.beatsPerBar,
    downbeatInMs: Math.min(downbeatInMs, Math.round(period * meter.beatsPerBar * 1000)),
    meterConfidence: meter.confidence,
    meterOffset: meter.offset,
  };
}
