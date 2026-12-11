// Захват системного звука в raw PCM через ffmpeg. Источник — loopback-устройство:
// Windows dshow («Стерео микшер», VB-Cable, Voicemeeter), Linux pulse monitor,
// macOS avfoundation (нужен виртуальный аудиодрайвер). Нет ffmpeg или устройства —
// модуль честно деградирует до метаданных ОС (без ритма).
import { spawn, type ChildProcess } from "node:child_process";
import { wasapiScriptPath } from "./wasapi-script.js";

export const SAMPLE_RATE = 22050;
// 8 секунд: на 6-секундном окне реальные треки дают заметно меньше уверенных
// попаданий (проверено на живой записи).
export const WINDOW_SECONDS = 8;

export type CaptureBackend = "wasapi" | "ffmpeg";

export interface CaptureSpec {
  backend: CaptureBackend;
  /** Только для ffmpeg: имя dshow/pulse-устройства. */
  device?: string;
}

/** Команда захвата: WASAPI-хелпер или ffmpeg, одинаковый выход PCM в stdout. */
export function captureCommand(spec: CaptureSpec): { file: string; args: string[] } {
  if (spec.backend === "wasapi") {
    return {
      file: "powershell",
      args: ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", wasapiScriptPath()],
    };
  }
  return { file: "ffmpeg", args: captureArgs(process.platform, spec.device ?? null) };
}

/** Имена аудиоустройств из вывода `ffmpeg -list_devices`. */
export function parseAudioDevices(stderr: string): string[] {
  const out: string[] = [];
  for (const m of stderr.matchAll(/"([^"]+)"\s*\(audio\)/g)) if (m[1]) out.push(m[1]);
  return out;
}

/** Loopback-устройства по убыванию предпочтения. */
const PREFERRED = [
  /stereo mix/i,
  /virtual-audio-capturer/i,
  /cable output/i,
  /voicemeeter out b2/i,
  /voicemeeter out b1/i,
  /voicemeeter out/i,
  /monitor/i,
];

export function pickCaptureDevice(names: string[]): string | null {
  for (const re of PREFERRED) {
    const hit = names.find((name) => re.test(name));
    if (hit) return hit;
  }
  return null;
}

/** Аргументы ffmpeg для нужной платформы; хвост — сырой моно-PCM в stdout. */
export function captureArgs(platform: NodeJS.Platform, device: string | null): string[] {
  const tail = ["-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-"];
  if (platform === "win32") {
    return ["-hide_banner", "-loglevel", "error", "-f", "dshow", "-i", `audio=${device ?? ""}`, ...tail];
  }
  if (platform === "darwin") {
    return ["-hide_banner", "-loglevel", "error", "-f", "avfoundation", "-i", `:${device ?? "0"}`, ...tail];
  }
  return ["-hide_banner", "-loglevel", "error", "-f", "pulse", "-i", device ?? "default.monitor", ...tail];
}

/** Причина смерти процесса захвата: бэкенд, код выхода и хвост stderr. */
export function captureExitMessage(
  backend: CaptureBackend,
  code: number | null,
  tail: string,
): string {
  const who = backend === "wasapi" ? "wasapi helper" : "ffmpeg";
  const detail = tail.trim();
  return detail ? `${who} exited ${code}: ${detail}` : `${who} exited ${code}`;
}

function probeDevices(): Promise<string[]> {
  return new Promise((resolve) => {
    let stderr = "";
    const child = spawn("ffmpeg", ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"], { windowsHide: true });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += String(chunk);
    });
    child.on("error", () => resolve([]));
    child.on("close", () => resolve(parseAudioDevices(stderr)));
    setTimeout(() => child.kill(), 4000).unref?.();
  });
}

/** Имя устройства: из конфига, иначе автоопределение (Windows) или дефолт. */
export async function resolveDevice(configured?: string): Promise<string | null> {
  const manual = configured?.trim();
  if (manual) return manual;
  if (process.platform === "win32") return pickCaptureDevice(await probeDevices());
  if (process.platform === "darwin") return null; // нужен явный виртуальный вход
  return "default.monitor";
}

/** Кольцевой буфер сырого PCM: всегда хранит последние `WINDOW_SECONDS`. */
export class PcmRing {
  private readonly data = new Int16Array(WINDOW_SECONDS * SAMPLE_RATE);
  private pos = 0;

  push(chunk: Buffer): void {
    const n = Math.min(Math.floor(chunk.length / 2), this.data.length);
    for (let i = 0; i < n; i++) {
      this.data[this.pos] = chunk.readInt16LE(i * 2);
      this.pos = (this.pos + 1) % this.data.length;
    }
  }

  /** Окно в хронологическом порядке, сэмплы −1..1. */
  window(): Float32Array {
    const out = new Float32Array(this.data.length);
    for (let i = 0; i < out.length; i++) out[i] = this.data[(this.pos + i) % this.data.length] / 32768;
    return out;
  }
}

export class AudioCapture {
  readonly ring = new PcmRing();
  private child: ChildProcess | null = null;
  private stopped = false;

  constructor(
    private readonly spec: CaptureSpec,
    private readonly onFail: (reason: string) => void,
  ) {}

  start(): void {
    const { file, args } = captureCommand(this.spec);
    const child = spawn(file, args, { windowsHide: true });
    this.child = child;
    child.stdout?.on("data", (chunk: Buffer) => this.ring.push(chunk));
    let tail = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      tail = (tail + String(chunk)).slice(-400);
    });
    child.on("error", (e) => {
      if (!this.stopped) this.onFail(e.message);
    });
    child.on("close", (code) => {
      if (!this.stopped) this.onFail(captureExitMessage(this.spec.backend, code, tail));
    });
  }

  stop(): void {
    this.stopped = true;
    this.child?.kill();
    this.child = null;
  }
}
