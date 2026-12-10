// Гейт «звучит ли система» + PLL поверх покадровых оценок. Оценка на окне
// дёргается (октава, фаза), поэтому выход ведёт фазовую петлю: период и фазу
// подтягиваем маленькими шагами, а не переставляем целиком. Октавный перескок
// (60↔120) требует долгого упорства — иначе маскот кивает вдвое реже.
import { estimateBeat, windowLevel } from "./beat.js";
import { SAMPLE_RATE } from "./capture.js";

export interface AudioTick {
  playing: boolean;
  bpm: number | null;
  /** Мс с последнего удара на момент конца окна. */
  phaseMs: number;
  /** Долей в баре. */
  beatsPerBar: number;
  /** Мс до следующей сильной доли на момент конца окна. */
  downbeatInMs: number;
  /** 0..1: насколько уверенно найден бар. */
  meterConfidence: number;
}

const ON_MS = 700;
const OFF_MS = 1400;
const LIVE_SECONDS = 0.6;
const LEVEL_FLOOR = 0.004;
const BEAT_STALE_MS = 8000;
/** Непрерывный звук перед тем, как верить оценке темпа. */
const SETTLE_MS = 1500;
/** Тяжёлый анализ (FFT по 8 с) — не чаще этого, гейт считается каждый тик. */
const ANALYZE_MS = 900;
const MIN_METER_CONF = 0.35;
const METER_VOTES = 3;
const OCTAVE_VOTES = 8;
/** Доля ошибки фазы, которую исправляем за тик. */
const PHASE_GAIN = 0.25;

export class BeatTracker {
  private onSince = 0;
  private offSince = 0;
  private playing = false;
  private lastAt = 0;
  private beatAt = 0;
  private analyzeAt = 0;

  private periodMs = 0;
  private nextBeatAt = 0;
  private bpmOut = 0;
  private pendingPeriod = 0;
  private pendingVotes = 0;
  private phaseCandidate = 0;
  private phaseVotes = 0;

  private beatsPerBar = 4;
  private meterConfidence = 0;
  private meterKey = "4:0";
  private meterCandidate = "";
  private meterVotes = 0;
  private barClock = 0;

  update(samples: Float32Array, nowMs: number): AudioTick {
    const dt = this.lastAt ? Math.min(2000, nowMs - this.lastAt) : 0;
    this.lastAt = nowMs;

    // Фазовая петля идёт сама: даже без новой оценки сильная доля не стоит.
    if (this.periodMs > 0) {
      let guard = 0;
      while (this.nextBeatAt <= nowMs && guard++ < 64) this.nextBeatAt += this.periodMs;
      const barMs = this.periodMs * this.beatsPerBar;
      if (this.barClock > 0) this.barClock = ((this.barClock - dt) % barMs + barMs) % barMs;
    }

    const live = windowLevel(samples, SAMPLE_RATE, LIVE_SECONDS) > LEVEL_FLOOR;
    // Первые секунды после старта окно ещё наполовину из тишины: оценка темпа
    // там мусорная (81 BPM из трёх секунд тишины). Ждём непрерывный звук.
    const settled = live && this.onSince !== 0 && nowMs - this.onSince >= SETTLE_MS;
    if (settled && nowMs - this.analyzeAt >= ANALYZE_MS) {
      this.analyzeAt = nowMs;
      const estimate = estimateBeat(samples, SAMPLE_RATE);
      if (estimate) {
        this.beatAt = nowMs;
        this.followTempo(estimate.bpm);
        this.correctPhase(estimate.phaseMs, estimate.bpm, nowMs);
        this.followMeter(estimate.beatsPerBar, estimate.meterOffset, estimate.meterConfidence, estimate.downbeatInMs);
      }
    } else if (this.periodMs > 0 && nowMs - this.beatAt > BEAT_STALE_MS) {
      this.periodMs = 0;
      this.bpmOut = 0;
      this.meterConfidence = 0;
      this.barClock = 0;
    }

    if (live) {
      this.offSince = 0;
      if (this.onSince === 0) this.onSince = nowMs;
    } else {
      this.onSince = 0;
      if (this.offSince === 0) this.offSince = nowMs;
    }
    if (this.playing) {
      if (!live && this.offSince !== 0 && nowMs - this.offSince >= OFF_MS) this.playing = false;
    } else if (live && this.onSince !== 0 && nowMs - this.onSince >= ON_MS) {
      this.playing = true;
    }

    return {
      playing: this.playing,
      bpm: this.playing && this.bpmOut ? Math.round(this.bpmOut * 10) / 10 : null,
      phaseMs: this.playing ? this.phaseNow(nowMs) : 0,
      beatsPerBar: this.beatsPerBar,
      downbeatInMs: this.playing ? Math.round(this.barClock) : 0,
      meterConfidence: this.playing ? this.meterConfidence : 0,
    };
  }

  private phaseNow(nowMs: number): number {
    if (!this.periodMs) return 0;
    const toNext = ((this.nextBeatAt - nowMs) % this.periodMs + this.periodMs) % this.periodMs;
    return (this.periodMs - toNext) % this.periodMs;
  }

  /** Период тянем мелкими шагами; октаву принимаем только после долгого упорства. */
  private followTempo(bpm: number): void {
    if (!Number.isFinite(bpm) || bpm <= 0) return;
    const target = 60000 / bpm;
    if (!this.periodMs) {
      this.periodMs = target;
      this.bpmOut = bpm;
      return;
    }
    const rel = Math.abs(target - this.periodMs) / this.periodMs;
    if (rel < 0.03) {
      this.periodMs += (target - this.periodMs) * 0.2;
      this.pendingVotes = 0;
    } else {
      const need = rel > 0.45 ? OCTAVE_VOTES : 3;
      if (Math.abs(target - this.pendingPeriod) / this.periodMs < 0.03) this.pendingVotes++;
      else {
        this.pendingPeriod = target;
        this.pendingVotes = 1;
      }
      if (this.pendingVotes >= need) {
        this.periodMs = target;
        this.pendingVotes = 0;
      }
    }
    this.bpmOut = 60000 / this.periodMs;
  }

  /** Фаза — PLL: сдвигаем сетку на четверть ошибки, без скачков. Крупный
   *  сдвиг (удар ↔ офбит) принимаем только после трёх согласных оценок. */
  private correctPhase(phaseMs: number, bpm: number, nowMs: number): void {
    const estPeriod = 60000 / bpm;
    const measuredNext = estPeriod - phaseMs;
    if (!this.nextBeatAt) {
      this.nextBeatAt = nowMs + measuredNext;
      return;
    }
    const predicted = this.nextBeatAt - nowMs;
    const err = (((predicted - measuredNext) % estPeriod) + estPeriod * 1.5) % estPeriod - estPeriod / 2;
    if (Math.abs(err) / estPeriod > 0.3) {
      if (Math.abs(err - this.phaseCandidate) < estPeriod * 0.1) this.phaseVotes++;
      else {
        this.phaseCandidate = err;
        this.phaseVotes = 1;
      }
      if (this.phaseVotes < 3) return;
    } else {
      this.phaseVotes = 0;
    }
    this.nextBeatAt -= err * PHASE_GAIN;
  }

  /** Бар меняем только по трём согласным уверенным оценкам; часы бара идут сами. */
  private followMeter(bar: number, offset: number, confidence: number, downbeatInMs: number): void {
    const barMs = (this.periodMs || 500) * this.beatsPerBar;
    if (this.barClock <= 0) this.barClock = barMs;
    if (confidence < MIN_METER_CONF) return;

    const key = `${bar}:${offset}`;
    if (key === this.meterKey) {
      this.meterConfidence = confidence;
      const err = (((downbeatInMs - this.barClock) % barMs) + barMs * 1.5) % barMs - barMs / 2;
      this.barClock = ((this.barClock + err * PHASE_GAIN) % barMs + barMs) % barMs;
      this.meterVotes = 0;
      return;
    }
    if (key === this.meterCandidate) this.meterVotes++;
    else {
      this.meterCandidate = key;
      this.meterVotes = 1;
    }
    if (this.meterVotes >= METER_VOTES) {
      this.meterKey = key;
      this.beatsPerBar = bar;
      this.meterConfidence = confidence;
      this.barClock = downbeatInMs % (this.periodMs * bar);
      this.meterVotes = 0;
    }
  }
}
