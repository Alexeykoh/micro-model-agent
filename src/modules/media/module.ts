// Опциональный модуль системного звука. Не critical: нет захвата — работаем по
// метаданным ОС (наушники без ритма), а не гасим оверлей.
//
// Два источника складываются: метаданные плеера дают `playing` (работает даже
// когда звук идёт мимо loopback-устройства), захват даёт темп и фазу удара.
import type { AgentModule } from "../types.js";
import { setMusicState } from "../../core/api/music-state.js";
import { debounce, shouldEmit, type MediaSnapshot } from "./detector.js";
import { readOsMedia } from "./os-media.js";
import { AudioCapture, resolveDevice, type CaptureBackend, type CaptureSpec } from "./capture.js";
import { BeatTracker, type AudioTick } from "./audio.js";

export interface MediaModuleDeps {
  /** Явное устройство захвата; пусто — автоопределение. */
  device?: string;
  /** false — не пытаться слушать системный звук. */
  capture?: boolean;
  log?: (message: string, level?: "info" | "warn") => void;
  /** Источник метаданных ОС (DI для тестов; по умолчанию `readOsMedia`). */
  readMedia?: () => Promise<MediaSnapshot | null>;
}

/** Сколько тишины в захвате при `playing` по метаданным считаем тревогой. */
const SILENT_ALERT_MS = 20_000;

export class MediaModule implements AgentModule {
  name = "media";
  private last: MediaSnapshot | null = null;
  private pending: MediaSnapshot | null = null;
  private lastMs = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private startTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private listeners = new Set<(s: MediaSnapshot) => void>();
  private capture: AudioCapture | null = null;
  private tracker: BeatTracker | null = null;
  private audioTimer: ReturnType<typeof setInterval> | null = null;
  private audio: AudioTick | null = null;
  private device = "";
  private backend: CaptureBackend = "ffmpeg";
  private lastSent = 0;
  private silentSince = 0;
  private alerted = false;
  private healthReason: string | null = null;

  constructor(
    private readonly pollMs: number,
    private readonly isEnabled: () => boolean = () => true,
    private readonly deps: MediaModuleDeps = {},
  ) {}

  async setup(): Promise<void> {
    // Метаданные — базовый путь: он работает всегда и включает наушники даже
    // там, где loopback-устройства нет вовсе.
    // Старт не блокирует bootstrap: на Windows poll — это PowerShell/WinRT
    // (~1–2 с), поэтому первый опрос и запуск захвата уходят в следующий тик.
    this.disposed = false;
    this.timer = setInterval(() => void this.poll(), this.pollMs);
    this.startTimer = setTimeout(() => {
      this.startTimer = null;
      void this.initialPoll();
    }, 0);
  }

  private async initialPoll(): Promise<void> {
    await this.poll();
    if (this.disposed) return;
    if (this.deps.capture !== false) await this.startAudio();
  }

  /**
   * Windows: WASAPI loopback по умолчанию (не требует настройки маршрутизации).
   * Явно выбранное устройство или другие ОС — ffmpeg с monitor-входом.
   */
  private async startAudio(): Promise<void> {
    if (process.platform === "win32" && !this.deps.device) {
      this.startCapture({ backend: "wasapi" }, "default output (WASAPI loopback)");
      return;
    }
    await this.startFfmpegFallback();
  }

  private async startFfmpegFallback(): Promise<void> {
    const device = await resolveDevice(this.deps.device);
    if (device) {
      this.startCapture({ backend: "ffmpeg", device }, device);
      return;
    }
    this.healthReason = "no loopback device";
    this.deps.log?.("audio capture: no loopback device, metadata only", "warn");
  }

  private startCapture(spec: CaptureSpec, label: string): void {
    this.backend = spec.backend;
    this.device = label;
    const capture = new AudioCapture(spec, (reason) => this.degrade(reason));
    capture.start();
    this.capture = capture;
    this.tracker = new BeatTracker();
    this.silentSince = 0;
    this.alerted = false;
    this.healthReason = null;
    this.deps.log?.(`audio capture: ${label}`);
    this.audioTimer = setInterval(() => this.tickAudio(), 250);
  }

  teardown(): void {
    this.disposed = true;
    if (this.startTimer) clearTimeout(this.startTimer);
    this.startTimer = null;
    if (this.timer) clearInterval(this.timer);
    if (this.audioTimer) clearInterval(this.audioTimer);
    this.timer = null;
    this.audioTimer = null;
    this.capture?.stop();
    this.capture = null;
    this.tracker = null;
    this.listeners.clear();
  }

  health(): { status: "ok" | "degraded"; reason?: string } {
    if (this.healthReason) return { status: "degraded", reason: this.healthReason };
    if (this.silentSince && Date.now() - this.silentSince >= SILENT_ALERT_MS) {
      return { status: "degraded", reason: `capture device "${this.device}" carries no signal` };
    }
    return this.last?.source === "unavailable"
      ? { status: "degraded", reason: "no OS media source" }
      : { status: "ok" };
  }

  onChange(cb: (s: MediaSnapshot) => void): () => void {
    this.listeners.add(cb);
    if (this.last) cb(this.last);
    return () => this.listeners.delete(cb);
  }

  /** Захват умер: с WASAPI пробуем ffmpeg-loopback, иначе остаёмся на метаданных. */
  private degrade(reason: string): void {
    if (!this.capture) return;
    const failed = this.backend;
    this.capture.stop();
    this.capture = null;
    this.tracker = null;
    this.audio = null;
    if (this.audioTimer) clearInterval(this.audioTimer);
    this.audioTimer = null;
    this.deps.log?.(`audio capture failed (${failed}): ${reason}`, "warn");
    if (failed === "wasapi") {
      void this.startFfmpegFallback();
      this.emit();
      return;
    }
    this.healthReason = `capture failed: ${reason}`;
    this.emit();
  }

  /** Единое состояние: `playing` — метаданные ИЛИ звук; темп — только из звука. */
  private emit(): void {
    const audioOn = !!this.audio?.playing;
    const playing = audioOn || !!this.last?.playing;
    const bpm = audioOn ? this.audio?.bpm ?? null : null;
    const phaseMs = bpm ? this.audio?.phaseMs ?? 0 : 0;
    const beatsPerBar = audioOn ? this.audio?.beatsPerBar ?? 4 : 4;
    const downbeatMs = bpm ? this.audio?.downbeatInMs ?? 0 : 0;
    const meterConfidence = bpm ? this.audio?.meterConfidence ?? 0 : 0;
    const source = this.capture ? "capture" : this.last?.source ?? "unavailable";
    const snapshot: MediaSnapshot = {
      playing,
      source,
      ...(this.last?.title ? { title: this.last.title } : {}),
      ...(this.last?.artist ? { artist: this.last.artist } : {}),
      ...(bpm ? { bpm } : {}),
    };
    setMusicState({ playing, bpm, phaseMs, beatsPerBar, downbeatMs, meterConfidence });
    for (const cb of this.listeners) cb(snapshot);
  }

  /** Раз в секунду: ритм по 6-секундному окну плюс гейт «звучит/тихо». */
  private tickAudio(): void {
    if (!this.capture || !this.tracker || !this.isEnabled()) return;
    const tick = this.tracker.update(this.capture.ring.window(), Date.now());
    const changed = !this.audio
      || this.audio.playing !== tick.playing
      || this.audio.bpm !== tick.bpm;
    const refresh = tick.playing && Date.now() - this.lastSent >= 3000;
    this.audio = tick;
    this.trackSignal(tick);
    if (changed || refresh) {
      this.lastSent = Date.now();
      this.emit();
    }
  }

  /**
   * Захват жив, но молчит, пока плеер отчитывается `playing`: скорее всего
   * устройство не является loopback и звук идёт мимо него. Пишем один раз.
   */
  private trackSignal(tick: AudioTick): void {
    if (!this.last?.playing || tick.playing) {
      this.silentSince = 0;
      this.alerted = false;
      return;
    }
    if (!this.silentSince) this.silentSince = Date.now();
    if (!this.alerted && Date.now() - this.silentSince >= SILENT_ALERT_MS) {
      this.alerted = true;
      // Compact REPL: терминал не шумим — состояние видно через health()/doctor,
      // детали молча уходят через существующие каналы диагностики.
    }
  }

  private async poll(): Promise<void> {
    if (!this.isEnabled()) {
      setMusicState({ playing: false, bpm: null, phaseMs: 0 });
      // Сбрасываем снимок, иначе после повторного включения первый опрос
      // покажется «неизменным» и оверлей не вернётся.
      this.last = null;
      this.pending = null;
      this.audio = null;
      return;
    }
    const now = Date.now();
    const next = await (this.deps.readMedia ?? readOsMedia)();
    // Временная недоступность источника — не «музыка выключилась». Состояние
    // сохраняем, иначе оверлей мигает при каждом сбое опроса.
    if (!next) return;
    if (next.source === "unavailable") return;
    const settled = debounce(next, this.pending, now, this.lastMs);
    this.pending = settled;
    if (!settled || !shouldEmit(settled, this.last)) return;
    this.pending = null;
    this.lastMs = now;
    this.last = settled;
    this.emit();
  }
}
