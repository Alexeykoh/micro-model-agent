// Захват системного звука: разбор устройств ffmpeg, выбор loopback, аргументы
// платформ и кольцевой буфер PCM.
import { describe, it, expect } from "vitest";
import {
  PcmRing,
  SAMPLE_RATE,
  WINDOW_SECONDS,
  captureArgs,
  captureCommand,
  captureExitMessage,
  parseAudioDevices,
  pickCaptureDevice,
} from "../src/modules/media/capture.js";
import { WASAPI_SCRIPT } from "../src/modules/media/wasapi-script.js";

const DEVICES = `[dshow @ 0000] DirectShow video devices
[dshow @ 0000]  "HD WebCam" (video)
[dshow @ 0000] DirectShow audio devices
[dshow @ 0000]  "Микрофон (USB Audio)" (audio)
[dshow @ 0000]  "CABLE Output (VB-Audio Virtual Cable)" (audio)
[dshow @ 0000]  Alternative name "@device_cm_{33D9A762}"
`;

describe("media capture: devices", () => {
  it("parses only audio devices", () => {
    expect(parseAudioDevices(DEVICES)).toEqual([
      "Микрофон (USB Audio)",
      "CABLE Output (VB-Audio Virtual Cable)",
    ]);
  });

  it("prefers loopback over microphones", () => {
    expect(pickCaptureDevice(["Микрофон (USB Audio)", "CABLE Output (VB-Audio Virtual Cable)"]))
      .toBe("CABLE Output (VB-Audio Virtual Cable)");
    expect(pickCaptureDevice(["Stereo Mix (Realtek)", "CABLE Output"])).toBe("Stereo Mix (Realtek)");
    expect(pickCaptureDevice(["Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)"]))
      .toBe("Voicemeeter Out B1 (VB-Audio Voicemeeter VAIO)");
  });

  it("returns null when there is no loopback device", () => {
    expect(pickCaptureDevice(["Микрофон (USB Audio)"])).toBeNull();
    expect(pickCaptureDevice([])).toBeNull();
  });
});

describe("media capture: ffmpeg args", () => {
  it("uses dshow on Windows and pipes raw mono PCM", () => {
    const args = captureArgs("win32", "CABLE Output");
    expect(args).toContain("dshow");
    expect(args).toContain("audio=CABLE Output");
    expect(args.slice(-7)).toEqual(["-ac", "1", "-ar", String(SAMPLE_RATE), "-f", "s16le", "-"]);
    expect(args.at(-1)).toBe("-");
  });

  it("uses the pulse monitor on Linux", () => {
    const args = captureArgs("linux", null);
    expect(args).toContain("pulse");
    expect(args).toContain("default.monitor");
  });

  it("uses avfoundation on macOS", () => {
    const args = captureArgs("darwin", null);
    expect(args).toContain("avfoundation");
    expect(args).toContain(":0");
  });
});

describe("media capture: ring buffer", () => {
  const chunk = (...values: number[]): Buffer => {
    const b = Buffer.alloc(values.length * 2);
    values.forEach((v, i) => b.writeInt16LE(v, i * 2));
    return b;
  };

  it("keeps samples in chronological order", () => {
    const ring = new PcmRing();
    ring.push(chunk(1, 2, 3));
    ring.push(chunk(4, 5));
    expect(Array.from(ring.window().slice(-5))).toEqual([1, 2, 3, 4, 5].map((v) => v / 32768));
  });

  it("keeps only the last window after overflow", () => {
    const ring = new PcmRing();
    const size = SAMPLE_RATE * WINDOW_SECONDS;
    ring.push(Buffer.alloc(size * 2, 0));
    ring.push(chunk(1000));
    const out = ring.window();
    expect(out.length).toBe(size);
    expect(out.at(-1)).toBeCloseTo(1000 / 32768, 6);
    expect(out.at(-2)).toBe(0);
  });
});

describe("media capture: backend", () => {
  it("uses the WASAPI helper without any device", () => {
    const cmd = captureCommand({ backend: "wasapi" });
    expect(cmd.file).toBe("powershell");
    expect(cmd.args).toContain("-ExecutionPolicy");
    expect(cmd.args.at(-1)).toMatch(/mma-wasapi-loopback\.ps1$/);
  });

  it("uses ffmpeg when a device is configured", () => {
    const cmd = captureCommand({ backend: "ffmpeg", device: "CABLE Output" });
    expect(cmd.file).toBe("ffmpeg");
    expect(cmd.args).toContain("audio=CABLE Output");
  });

  it("ships a self-contained loopback script", () => {
    expect(WASAPI_SCRIPT).toContain("0x00020000");
    expect(WASAPI_SCRIPT).toContain("GetDefaultAudioEndpoint");
    expect(WASAPI_SCRIPT).toContain("MmaWasapiLoopback");
    expect(WASAPI_SCRIPT).toContain("[MmaWasapiLoopback]::Stream()");
  });

  it("reconnects when the output device or audio service changes", () => {
    expect(WASAPI_SCRIPT).toContain("0x88890004"); // AUDCLNT_E_DEVICE_INVALIDATED
    expect(WASAPI_SCRIPT).toContain("0x88890010"); // AUDCLNT_E_SERVICE_NOT_RUNNING
    expect(WASAPI_SCRIPT).toContain("0x88890026"); // AUDCLNT_E_RESOURCES_INVALIDATED
    expect(WASAPI_SCRIPT).toContain("StreamOnce");
    expect(WASAPI_SCRIPT).toContain("reconnecting");
  });

  it("reports failures as UTF-8 with the HRESULT in hex", () => {
    expect(WASAPI_SCRIPT).toContain("[Text.Encoding]::UTF8.GetBytes");
    expect(WASAPI_SCRIPT).toContain("[Console]::OpenStandardError()");
    expect(WASAPI_SCRIPT).toContain('hr=0x" + hr.ToString("X8")');
  });

  it("names the backend that actually exited", () => {
    const wasapi = captureExitMessage("wasapi", 1, "wasapi initialize failed, hr=0x88890008");
    expect(wasapi).toContain("wasapi helper exited 1");
    expect(wasapi).not.toContain("ffmpeg");
    expect(captureExitMessage("ffmpeg", 1, "boom")).toBe("ffmpeg exited 1: boom");
    expect(captureExitMessage("ffmpeg", 0, "  ")).toBe("ffmpeg exited 0");
  });
});
