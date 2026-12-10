// Спектральные огибающие ритма: окно Ханна + FFT, положительные приращения
// магнитуд (спектральный поток) отдельно по всему спектру и по низкой полосе.
export const FRAME = 1024;
export const HOP = 256;
const FFT_SIZE = 1024;
const WEIGHT_UP_TO = Math.round((4000 / 22050) * (FFT_SIZE / 2));
/** Бочка/низ: до ~150 Гц, отдельно от полного потока. */
const BASS_UP_TO = Math.max(2, Math.round((150 / 22050) * (FFT_SIZE / 2)));

export interface BeatEnvelopes {
  /** Полный спектральный поток (с весом низких частот). */
  flux: Float32Array;
  /** Поток только в низкой полосе — акцент бочки, главный признак сильной доли. */
  bass: Float32Array;
}

/** Радикс-2 FFT на месте. */
function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i]; re[i] = re[j]; re[j] = tr;
      const ti = im[i]; im[i] = im[j]; im[j] = ti;
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cwr = 1;
      let cwi = 0;
      for (let j = 0; j < len / 2; j++) {
        const ur = re[i + j];
        const ui = im[i + j];
        const xr = re[i + j + len / 2];
        const xi = im[i + j + len / 2];
        const vr = xr * cwr - xi * cwi;
        const vi = xr * cwi + xi * cwr;
        re[i + j] = ur + vr;
        im[i + j] = ui + vi;
        re[i + j + len / 2] = ur - vr;
        im[i + j + len / 2] = ui - vi;
        const nwr = cwr * wr - cwi * wi;
        cwi = cwr * wi + cwi * wr;
        cwr = nwr;
      }
    }
  }
}

/**
 * Спектральный поток: сумма положительных приращений магнитуд по бинам.
 * В отличие от разницы громкости переживает компрессию и мастеринг —
 * у плотного микса энергия почти ровная, а спектр всё равно меняется на удар.
 */
export function beatEnvelopes(samples: Float32Array): BeatEnvelopes {
  const n = samples.length < FFT_SIZE ? 0 : Math.floor((samples.length - FFT_SIZE) / HOP) + 1;
  const flux = new Float32Array(n);
  const bass = new Float32Array(n);
  const re = new Float64Array(FFT_SIZE);
  const im = new Float64Array(FFT_SIZE);
  const hann = new Float64Array(FFT_SIZE);
  for (let i = 0; i < FFT_SIZE; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT_SIZE);
  let prev = new Float64Array(FFT_SIZE / 2);
  for (let f = 0; f < n; f++) {
    const at = f * HOP;
    for (let i = 0; i < FFT_SIZE; i++) {
      re[i] = samples[at + i] * hann[i];
      im[i] = 0;
    }
    fft(re, im);
    const mag = new Float64Array(FFT_SIZE / 2);
    let all = 0;
    let low = 0;
    for (let k = 1; k < FFT_SIZE / 2; k++) {
      mag[k] = Math.hypot(re[k], im[k]);
      const rise = mag[k] - prev[k];
      if (rise > 0) {
        all += k <= WEIGHT_UP_TO ? rise : rise * 0.3;
        if (k <= BASS_UP_TO) low += rise;
      }
    }
    flux[f] = all / (FFT_SIZE / 2);
    bass[f] = low / (FFT_SIZE / 2);
    prev = mag;
  }
  return { flux, bass };
}
