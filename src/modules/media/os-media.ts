// Платформенный опрос «now playing». Каждая ОС — отдельная функция, чтобы
// module.ts оставался тестируемым, а недоступность источника была честной.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MediaSnapshot } from "./detector.js";
import { readMprisDbus, type Probe } from "./mpris.js";

const run = promisify(execFile);

const probe: Probe = async (file, args) => {
  try {
    const { stdout } = await run(file, args, { timeout: 3000 });
    return stdout.trim();
  } catch {
    return null;
  }
};

/** Linux: MPRIS через playerctl, если он установлен. */
async function readPlayerctl(runProbe: Probe): Promise<MediaSnapshot | null> {
  const status = await runProbe("playerctl", ["status"]);
  if (!status) return null;
  const title = await runProbe("playerctl", ["metadata", "xesam:title"]);
  const artist = await runProbe("playerctl", ["metadata", "xesam:artist"]);
  return {
    playing: status.toLowerCase() === "playing",
    source: "mpris",
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
  };
}

/** Linux: playerctl — удобный путь, но его часто нет; иначе D-Bus напрямую. */
export async function readMpris(runProbe: Probe = probe): Promise<MediaSnapshot | null> {
  return (await readPlayerctl(runProbe)) ?? readMprisDbus(runProbe);
}

/** Windows: SystemMediaTransportControls через PowerShell/WinRT. */
async function readWinrt(): Promise<MediaSnapshot | null> {
  // PowerShell 5.1 не умеет напрямую AsTask() на WinRT-операциях — мост через
  // reflection на System.WindowsRuntimeSystemExtensions.AsTask<T>.
  const ps = [
    "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
    "function Await($op,$t){$m=[System.WindowsRuntimeSystemExtensions].GetMethods()|Where-Object{$_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1}|Select-Object -First 1;$g=$m.MakeGenericMethod($t);$task=$g.Invoke($null,@($op));$task.Wait();return $task.Result}",
    "$t=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]",
    "$mgr=Await ($t::RequestAsync()) $t",
    "$s=$mgr.GetCurrentSession()",
    "if($s){$pt=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime];$i=Await ($s.TryGetMediaPropertiesAsync()) $pt;$p=$s.GetPlaybackInfo();[Console]::WriteLine(($p.PlaybackStatus -eq 'Playing').ToString()+'|'+$i.Title+'|'+$i.Artist)}else{[Console]::WriteLine('NO_SESSION')}",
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
