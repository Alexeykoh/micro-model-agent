// Linux: MPRIS без playerctl — прямой D-Bus через gdbus/dbus-send.
import { describe, it, expect } from "vitest";
import { parsePlayerNames, parseProperties, readMprisDbus, type Probe } from "../src/modules/media/mpris.js";
import { readMpris } from "../src/modules/media/os-media.js";

const NAMES = "(['org.freedesktop.DBus', ':1.4', 'org.mpris.MediaPlayer2.chromium.instance8357'],)";
const NAMES_LITERAL = "array [ org.freedesktop.DBus :1.4 org.mpris.MediaPlayer2.chromium ]";
const PROPS = "({'Metadata': <{'xesam:title': <'White Hag'>, 'xesam:artist': <['Acid Mammoth']>}>, 'PlaybackStatus': <'Playing'>},)";
const PROPS_LITERAL = [
  "   array [",
  "      dict entry(",
  "         Metadata         variant             array [",
  "               dict entry(",
  "                  xesam:artist                  variant                      array [",
  "                        Acid Mammoth                     ]",
  "               )",
  "               dict entry(",
  "                  xesam:title                  variant                      White Hag               )",
  "            ]",
  "      )",
  "      dict entry(",
  "         PlaybackStatus         variant             Playing      )",
  "   ]",
].join("\n");

function gdbusProbe(props = PROPS): Probe {
  return async (file, args) => {
    if (file !== "gdbus") return null;
    if (args.includes("org.freedesktop.DBus.ListNames")) return NAMES;
    return props;
  };
}

describe("MPRIS через D-Bus", () => {
  it("достаёт имена плееров из GVariant и literal-ответов", () => {
    expect(parsePlayerNames(NAMES)).toEqual(["org.mpris.MediaPlayer2.chromium.instance8357"]);
    expect(parsePlayerNames(NAMES_LITERAL)).toEqual(["org.mpris.MediaPlayer2.chromium"]);
    expect(parsePlayerNames(null)).toEqual([]);
  });

  it("читает статус и метаданные в обоих форматах", () => {
    const expected = { playing: true, title: "White Hag", artist: "Acid Mammoth" };
    expect(parseProperties(PROPS)).toEqual(expected);
    expect(parseProperties(PROPS_LITERAL)).toEqual(expected);
    expect(parseProperties("({})")).toBeNull();
  });

  it("выбирает играющий плеер, а не первый попавшийся", async () => {
    const probe: Probe = async (file, args) => {
      if (file !== "gdbus") return null;
      if (args.includes("org.freedesktop.DBus.ListNames")) {
        return "(['org.mpris.MediaPlayer2.mpv', 'org.mpris.MediaPlayer2.chromium'],)";
      }
      return args.includes("--dest=org.mpris.MediaPlayer2.chromium") || args.includes("org.mpris.MediaPlayer2.chromium")
        ? PROPS
        : PROPS.replace("<'Playing'>", "<'Paused'>");
    };
    expect(await readMprisDbus(probe)).toEqual({
      playing: true, source: "mpris", title: "White Hag", artist: "Acid Mammoth",
    });
  });

  it("падает на dbus-send, если gdbus отсутствует", async () => {
    const probe: Probe = async (file, args) => {
      if (file === "gdbus") return null;
      if (args.includes("org.freedesktop.DBus.ListNames")) return NAMES_LITERAL;
      return PROPS_LITERAL;
    };
    expect(await readMprisDbus(probe)).toEqual({
      playing: true, source: "mpris", title: "White Hag", artist: "Acid Mammoth",
    });
  });

  it("Linux без playerctl всё равно видит музыку", async () => {
    const probe: Probe = async (file, args) => {
      if (file === "playerctl") return null;
      if (file === "gdbus") return gdbusProbe()(file, args);
      return null;
    };
    expect(await readMpris(probe)).toEqual({
      playing: true, source: "mpris", title: "White Hag", artist: "Acid Mammoth",
    });
  });

  it("при отсутствии плееров источник остаётся недоступным", async () => {
    const probe: Probe = async (file, args) =>
      file === "gdbus" && args.includes("ListNames") ? "([])" : null;
    expect(await readMprisDbus(probe)).toBeNull();
  });
});
