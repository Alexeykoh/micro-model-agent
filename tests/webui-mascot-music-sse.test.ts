// now_playing: глобальное SSE-событие, маскот реагирует независимо от сессии.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const face = readFileSync("src/modules/webui/assets/js/sse-face.ts", "utf8");
const music = readFileSync("src/modules/webui/assets/js/mascot-music.ts", "utf8");
// SSE-поток вынесен из `server.ts` в `events-stream.ts` (бюджет 300 строк).
const server = readFileSync("src/modules/webui/events-stream.ts", "utf8");

describe("now_playing SSE wiring", () => {
  it("listens for the global event in sse-face", () => {
    expect(face).toContain('es.addEventListener("now_playing"');
    expect(face).toContain("setNowPlaying(d.playing, bpm, phaseMs)");
  });
  it("imports the overlay state directly in sse-face", () => {
    expect(face).toContain('from "./mascot-music.js"');
    expect(music).toContain("export function setNowPlaying");
    expect(music).toContain("export function initNowPlaying");
  });
  it("writes the greeting on SSE connect", () => {
    expect(server).toContain("writeNowPlayingGreeting");
    expect(server).toContain("getMusicState()");
  });
  it("sends the tempo in the greeting", () => {
    const greeting = readFileSync("src/modules/webui/music-greeting.ts", "utf8");
    expect(greeting).toContain("bpm: music.bpm");
    expect(greeting).toContain("initial: true");
  });
});
