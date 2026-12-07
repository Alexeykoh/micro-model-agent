// now_playing: глобальное SSE-событие, маскот реагирует независимо от сессии.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const face = readFileSync("src/modules/webui/assets/js/sse-face.ts", "utf8");
const music = readFileSync("src/modules/webui/assets/js/mascot-music.ts", "utf8");
const server = readFileSync("src/modules/webui/server.ts", "utf8");

describe("now_playing SSE wiring", () => {
  it("listens for the global event in sse-face", () => {
    expect(face).toContain('es.addEventListener("now_playing"');
    expect(face).toContain("setNowPlaying(d.playing)");
  });
  it("imports the overlay state directly in sse-face", () => {
    expect(face).toContain('from "./mascot-music.js"');
    expect(music).toContain("export function setNowPlaying");
    expect(music).toContain("export function initNowPlaying");
  });
  it("writes the greeting on SSE connect", () => {
    expect(server).toContain("writeNowPlayingGreeting");
  });
});
