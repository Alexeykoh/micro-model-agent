// Платформенный опрос «now playing». Каждая ОС — отдельная функция, чтобы
// module.ts оставался тестируемым, а недоступность источника была честной.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MediaSnapshot } from "./detector.js";

const run = promisify(execFile);

async function probe(file: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run(file, args, { timeout: 3000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** Linux: MPRIS через playerctl. */
async function readMpris(): Promise<MediaSnapshot | null> {
  const status = await probe("playerctl", ["status"]);
  if (!status) return null;
  const title = await probe("playerctl", ["metadata", "xesam:title"]);
  const artist = await probe("playerctl", ["metadata", "xesam:artist"]);
  return {
    playing: status.toLowerCase() === "playing",
    source: "mpris",
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
  };
}

/** Windows: SystemMediaTransportControls через PowerShell/WinRT. */
async function readWinrt(): Promise<MediaSnapshot | null> {
  const ps = [
    "$m=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]::RequestAsync().AsTask().GetAwaiter().GetResult()",
    "$s=$m.GetCurrentSession()",
    "if($s){$i=$s.TryGetMediaPropertiesAsync().AsTask().GetAwaiter().GetResult();$p=$s.GetPlaybackInfo();[Console]::WriteLine(($p.PlaybackStatus -eq 'Playing').ToString()+'|'+$i.Title+'|'+$i.Artist)}",
  ].join(";");
  const out = await probe("powershell", ["-NoProfile", "-Command", ps]);
  if (!out) return null;
  const [flag, title, artist] = out.split("|");
  return {
    playing: flag === "True",
    source: "winrt",
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
  };
}

/** macOS: MediaPlayer через osascript (активный плеер). */
async function readMac(): Promise<MediaSnapshot | null> {
  const app = await probe("osascript", ["-e", 'tell application "System Events" to get name of first process whose frontmost is true']);
  if (!app) return null;
  const state = await probe("osascript", ["-e", `tell application "${app}" to get player state`]);
  if (!state) return null;
  return { playing: state.trim() === "playing", source: "mediaplayer" };
}

export async function readOsMedia(): Promise<MediaSnapshot> {
  const snap = process.platform === "win32" ? await readWinrt()
    : process.platform === "darwin" ? await readMac()
    : await readMpris();
  return snap ?? { playing: false, source: "unavailable" };
}
