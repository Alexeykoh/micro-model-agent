// Sound effects for the virtual slot. No audio files: short WebAudio tones,
// following the same autoplay-unlock policy as the rest of the web UI. Volume
// and the global on/off switch come from `ui.sounds` in the config.
import { resolveSoundPrefs } from "../../sounds.js";
import { settings } from "../../store.js";

type Tone = readonly [freq: number, delay: number, duration: number, type: OscillatorType];

const PATTERNS: Record<"lever" | "roll" | "stop" | "win" | "lose" | "refill", readonly Tone[]> = {
  lever: [
    [190, 0, 0.06, "square"],
    [130, 0.07, 0.08, "square"],
  ],
  roll: [
    [520, 0, 0.015, "square"],
    [620, 0.06, 0.015, "square"],
    [480, 0.12, 0.015, "square"],
    [560, 0.18, 0.015, "square"],
    [440, 0.24, 0.02, "square"],
  ],
  stop: [
    [300, 0, 0.04, "square"],
    [220, 0.04, 0.045, "square"],
  ],
  win: [
    [523, 0, 0.09, "triangle"],
    [659, 0.1, 0.09, "triangle"],
    [784, 0.2, 0.16, "triangle"],
  ],
  lose: [
    [210, 0, 0.08, "sine"],
    [150, 0.08, 0.12, "sine"],
  ],
  refill: [
    [660, 0, 0.07, "triangle"],
    [880, 0.08, 0.07, "triangle"],
    [990, 0.16, 0.12, "triangle"],
  ],
};

const GAIN = 0.07;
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

/** Plays a slot cue; unavailable audio or disabled sounds are a quiet no-op. */
export function playSlotSound(cue: keyof typeof PATTERNS): void {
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
  const level = GAIN * (prefs.volume / 100);
  for (const [freq, delay, duration, type] of PATTERNS[cue]) {
    const at = t0 + delay;
    const osc = ac.createOscillator();
    const gain = ac.createGain();
    osc.type = type;
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + duration);
    osc.connect(gain);
    gain.connect(ac.destination);
    osc.start(at);
    osc.stop(at + duration + 0.02);
  }
}
