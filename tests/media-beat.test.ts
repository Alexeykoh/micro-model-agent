// Детектор ритма: синтетические клик-треки, тишина и шум. Темп, фаза и
// уверенность должны быть честными: шум не должен «звучать» как музыка.
import { describe, it, expect } from "vitest";
import {
  estimateBeat,
  frameLevels,
  onsetEnvelope,
  windowLevel,
} from "../src/modules/media/beat.js";

const SR = 22050;

/** Клик-трек: короткие тональные атаки через равные промежутки. */
function clicks(bpm: number, offsetSec = 0, seconds = 6): Float32Array {
  const out = new Float32Array(Math.round(SR * seconds));
  const period = 60 / bpm;
  for (let t = offsetSec; t < seconds; t += period) {
    const at = Math.round(t * SR);
    for (let i = 0; i < SR * 0.03 && at + i < out.length; i++) {
      out[at + i] += Math.sin((2 * Math.PI * 1000 * i) / SR) * Math.exp(-i / (SR * 0.008)) * 0.7;
    }
  }
  return out;
}

function noise(seconds = 6, amplitude = 0.15): Float32Array {
  const out = new Float32Array(Math.round(SR * seconds));
  for (let i = 0; i < out.length; i++) out[i] = (Math.random() * 2 - 1) * amplitude;
  return out;
}

describe("media beat: primitives", () => {
  it("measures frame and window levels", () => {
    const silent = new Float32Array(SR);
    expect(windowLevel(silent, SR)).toBe(0);
    const loud = new Float32Array(SR).fill(0.5);
    expect(windowLevel(loud, SR)).toBeCloseTo(0.5, 5);
    expect(frameLevels(loud).length).toBeGreaterThan(80);
  });

  it("keeps attacks and drops steady loudness", () => {
    const flat = new Float32Array(60).fill(0.5);
    const env = onsetEnvelope(flat);
    expect(Math.max(...env)).toBeLessThan(1e-6);
    const step = new Float32Array(60);
    step.fill(0.1, 30);
    expect(Math.max(...onsetEnvelope(step))).toBeGreaterThan(0.05);
  });
});

describe("media beat: tempo", () => {
  it("finds 120 bpm", () => {
    const r = estimateBeat(clicks(120), SR);
    expect(r).not.toBeNull();
    expect(r!.bpm).toBeGreaterThan(118);
    expect(r!.bpm).toBeLessThan(122);
    expect(r!.confidence).toBeGreaterThan(0.5);
  });

  it("finds 90 bpm", () => {
    const r = estimateBeat(clicks(90), SR);
    expect(r!.bpm).toBeGreaterThan(88);
    expect(r!.bpm).toBeLessThan(92);
  });

  it("finds 174 bpm without doubling to 87", () => {
    const r = estimateBeat(clicks(174), SR);
    expect(r!.bpm).toBeGreaterThan(170);
    expect(r!.bpm).toBeLessThan(178);
  });

  it("reports the phase since the last beat", () => {
    // Удары с 0.2 с, окно 6 с → последний удар в 5.7 с, фаза ≈ 300 мс.
    const r = estimateBeat(clicks(120, 0.2), SR);
    expect(r).not.toBeNull();
    expect(r!.phaseMs).toBeGreaterThan(220);
    expect(r!.phaseMs).toBeLessThan(380);
  });

  it("ignores silence", () => {
    expect(estimateBeat(new Float32Array(SR * 6), SR)).toBeNull();
  });

  it("refuses to lock onto noise", () => {
    expect(estimateBeat(noise(), SR)).toBeNull();
  });

  it("needs at least two beats in the window", () => {
    expect(estimateBeat(clicks(120, 0, 0.4), SR)).toBeNull();
  });

  it("finds the strong beat of a 4/4 bar", () => {
    // Каждый удар — бочка, первая доля бара — в два раза громче.
    const out = new Float32Array(SR * 8);
    const period = 60 / 120;
    let beat = 0;
    for (let t = 0.2; t < 8; t += period, beat++) {
      const at = Math.round(t * SR);
      const gain = beat % 4 === 0 ? 0.9 : 0.45;
      for (let i = 0; i < SR * 0.1 && at + i < out.length; i++) {
        out[at + i] += Math.sin((2 * Math.PI * 55 * i) / SR) * Math.exp(-i / (SR * 0.03)) * gain;
      }
    }
    const r = estimateBeat(out, SR);
    expect(r).not.toBeNull();
    expect(r!.beatsPerBar).toBe(4);
    // До следующей сильной доли — меньше бара (4 удара по 0.5 с).
    expect(r!.downbeatInMs).toBeGreaterThanOrEqual(0);
    expect(r!.downbeatInMs).toBeLessThan(4 * 500);
  });
});
