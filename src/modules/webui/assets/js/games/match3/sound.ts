// WebAudio cues for match-3, with no audio files. Volume and the global on/off
// switch come from `ui.sounds`, exactly as in the slot machine.
import { resolveSoundPrefs } from "../../sounds.js";
import { settings } from "../../store.js";

type Tone = readonly [freq: number, delay: number, duration: number, type: OscillatorType];

const PATTERNS: Record<"select" | "swap" | "clear" | "fall" | "combo" | "over", readonly Tone[]> = {
  select: [[440, 0, 0.04, "square"]],
  swap: [
    [330, 0, 0.04, "square"],
    [440, 0.05, 0.05, "square"],
  ],
  clear: [
    [523, 0, 0.05, "triangle"],
    [659, 0.06, 0.06, "triangle"],
  ],
  fall: [
    [300, 0, 0.03, "sine"],
    [240, 0.05, 0.04, "sine"],
  ],
  combo: [
    [523, 0, 0.06, "square"],
    [659, 0.06, 0.06, "square"],
    [784, 0.12, 0.06, "triangle"],
    [1046, 0.18, 0.08, "triangle"],
    [1318, 0.25, 0.14, "triangle"],
  ],
  over: [
    [240, 0, 0.08, "sine"],
    [180, 0.09, 0.14, "sine"],
  ],
};

const GAIN = 0.06;
let audio: AudioContext | null = null;
let armed = false;

function context(): AudioContext | null {
  if (audio) return audio;
  if (typeof window !== "undefined" && typeof window.AudioContext === "function") {
    try {
      audio = new window.AudioContext();
    } catch {
      // No WebAudio in this browser: the game stays silent, not broken.
      return null;
    }
  }
  return audio;
}

function arm(): void {
  if (armed || typeof window === "undefined") return;
  armed = true;
  const resume = (): void => {
    const ac = context();
    if (ac && ac.state !== "running") void ac.resume().catch(() => { /* next gesture retries */ });
  };
  window.addEventListener("pointerdown", resume, { passive: true });
  window.addEventListener("keydown", resume, { passive: true });
}

/** Plays a match-3 cue; `level` raises the combo arpeggio on deeper cascades. */
export function playMatch3Sound(cue: keyof typeof PATTERNS, level = 1): void {
  const ui: unknown = settings.config?.ui;
  const prefs = resolveSoundPrefs((ui as { sounds?: unknown } | undefined)?.sounds);
  if (!prefs.enabled || prefs.volume <= 0) return;
  arm();
  const ac = context();
  if (!ac) return;
  if (ac.state !== "running") {
    void ac.resume().catch(() => { /* autoplay still blocked: cue skipped */ });
    return;
  }
  const t0 = ac.currentTime + 0.01;
  const peak = GAIN * (prefs.volume / 100);
  const bend = cue === "combo" ? 1 + (level - 1) * 0.08 : 1;
  for (const [freq, delay, duration, type] of PATTERNS[cue]) {
    const at = t0 + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.value = freq * bend;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(at);
    osc.stop(at + duration + 0.02);
  }
}
