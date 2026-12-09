// Linux: MPRIS через системный D-Bus. Не зависит от playerctl — использует
// gdbus (GLib) или dbus-send, присутствующие в обычной сессии Linux.
import type { MediaSnapshot } from "./detector.js";

export type Probe = (file: string, args: string[]) => Promise<string | null>;

type Tool = "gdbus" | "dbus-send";

const BUS = "org.freedesktop.DBus";
const BUS_PATH = "/org/freedesktop/DBus";
const PLAYER_IFACE = "org.mpris.MediaPlayer2.Player";
const PLAYER_PATH = "/org/mpris/MediaPlayer2";
const PLAYER_NAME = /^org\.mpris\.MediaPlayer2\.[A-Za-z0-9_.-]+$/;

/** GVariant-строка: читаем до неэкранированной кавычки. */
function quoted(raw: string, from: number): string | undefined {
  let out = "";
  for (let i = from; i < raw.length; i++) {
    const ch = raw.charAt(i);
    if (ch === "\\") {
      const next = raw.charAt(++i);
      out += next === "n" ? "\n" : next === "t" ? "\t" : next === "r" ? "\r" : next;
      continue;
    }
    if (ch === "'") return out;
    out += ch;
  }
  return undefined;
}

/** dbus-send --print-reply=literal добавляет в конце строки закрывающую `)`. */
function literal(value: string | undefined): string | undefined {
  const out = value?.replace(/\s*\)\s*$/, "").trim();
  return out || undefined;
}

function field(raw: string, gprefix: RegExp, lprefix: RegExp): string | undefined {
  const g = gprefix.exec(raw);
  if (g) return quoted(raw, g.index + g[0].length);
  const l = lprefix.exec(raw);
  return literal(l?.[1]);
}

/** Имена MPRIS-плееров из ListNames: GVariant и literal-форматы. */
export function parsePlayerNames(out: string | null): string[] {
  if (!out) return [];
  const names = new Set<string>();
  for (const m of out.matchAll(/'([^']+)'/g)) if (m[1]) names.add(m[1]);
  for (const name of out.split(/\s+/)) if (PLAYER_NAME.test(name)) names.add(name);
  return [...names].filter((name) => PLAYER_NAME.test(name));
}

/** PlaybackStatus и метаданные из Properties.GetAll; null — нет нужных полей. */
export function parseProperties(out: string | null): Omit<MediaSnapshot, "source"> | null {
  if (!out) return null;
  const status = field(out, /'PlaybackStatus':\s*<'/, /\bPlaybackStatus\s+variant\s+([A-Za-z]+)/);
  if (!status) return null;
  const title = field(out, /'xesam:title':\s*<'/, /\bxesam:title\s+variant\s+([^\n]+)/);
  const artist = field(out, /'xesam:artist':\s*<\[\s*'/, /\bxesam:artist\s+variant\s+array\s*\[\s*([^\]\n]+)/);
  return {
    playing: status === "Playing",
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
  };
}

async function call(
  probe: Probe,
  tool: Tool,
  dest: string,
  path: string,
  method: string,
  args: string[],
): Promise<string | null> {
  if (tool === "gdbus") {
    return probe("gdbus", ["call", "--session", "--dest", dest, "--object-path", path, "--method", method, ...args]);
  }
  return probe("dbus-send", ["--session", "--print-reply=literal", `--dest=${dest}`, path, method, ...args.map((a) => `string:${a}`)]);
}

/** Активный MPRIS-плеер, иначе первый доступный (с playing:false). */
export async function readMprisDbus(probe: Probe): Promise<MediaSnapshot | null> {
  const listArgs = ["call", "--session", "--dest", BUS, "--object-path", BUS_PATH, "--method", "org.freedesktop.DBus.ListNames"];
  const gdbusNames = parsePlayerNames(await probe("gdbus", listArgs));
  const tool: Tool = gdbusNames.length ? "gdbus" : "dbus-send";
  const names = gdbusNames.length
    ? gdbusNames
    : parsePlayerNames(await call(probe, "dbus-send", BUS, BUS_PATH, "org.freedesktop.DBus.ListNames", []));
  let paused: MediaSnapshot | null = null;
  for (const name of names) {
    const props = parseProperties(await call(probe, tool, name, PLAYER_PATH, "org.freedesktop.DBus.Properties.GetAll", [PLAYER_IFACE]));
    if (!props) continue;
    const snap: MediaSnapshot = { source: "mpris", ...props };
    if (props.playing) return snap;
    paused ??= snap;
  }
  return paused;
}
