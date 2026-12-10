// MMART: качание в такт реального трека — фаза, ограничение состояний,
// ноты от удара и запрет движения при reduced-motion.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  beatPhase,
  initNowPlaying,
  isRestingFace,
  musicBpm,
  musicRock,
  notePhase,
  setNowPlaying,
  tapSync,
} from "../src/modules/webui/assets/js/mascot-music.js";

const music = readFileSync("src/modules/webui/assets/js/mascot-music.ts", "utf8");
const draw = readFileSync("src/modules/webui/assets/js/mascot-draw.ts", "utf8");
const loader = readFileSync("src/modules/webui/assets/js/loader.ts", "utf8");

describe("MMART rhythm: beat phase", () => {
  it("takes the tempo from the track", () => {
    initNowPlaying(true, 120);
    expect(musicBpm()).toBe(120);
  });

  it("advances half a beat every 250 ms at 120 bpm", () => {
    initNowPlaying(true, 120);
    const a = beatPhase(1000);
    const b = beatPhase(1250);
    expect(b).toBeCloseTo((a + 0.5) % 1, 6);
  });

  it("keeps a neutral tempo when bpm is unknown or invalid", () => {
    initNowPlaying(true, 0);
    expect(musicBpm()).toBe(0);
    initNowPlaying(true, Number.NaN);
    expect(musicBpm()).toBe(0);
  });

  it("tap-sync resets the phase to the beat", () => {
    initNowPlaying(true, 120);
    tapSync();
    expect(beatPhase()).toBeLessThan(0.05);
  });

  it("takes the phase from the server's last beat", () => {
    // 300 мс с последнего удара при 120 bpm (период 500 мс) → фаза 0.6.
    initNowPlaying(true, 120, 300);
    expect(beatPhase()).toBeGreaterThan(0.55);
    expect(beatPhase()).toBeLessThan(0.65);
  });

  it("emits notes in time with the beat", () => {
    initNowPlaying(true, 120);
    // Фаза 0 → первая нота стартует, вторая — на середине такта.
    expect(notePhase(0, 0)).toBeLessThan(0.02);
    expect(Math.abs(notePhase(0, 1) - 0.5)).toBeLessThan(0.02);
  });
});

describe("MMART rhythm: rocking", () => {
  it("rocks only free faces", () => {
    expect(isRestingFace("idle")).toBe(true);
    expect(isRestingFace("queued")).toBe(true);
    expect(isRestingFace("done")).toBe(true);
    expect(isRestingFace("run")).toBe(false);
    expect(isRestingFace("think")).toBe(false);
  });

  it("stays still while the agent is busy", () => {
    initNowPlaying(true, 120);
    expect(musicRock("run")).toEqual({ rot: 0, dx: 0, dy: 0, sx: 1, sy: 1 });
  });

  it("sways a free face when music is on", () => {
    initNowPlaying(true, 120);
    const rock = musicRock("idle");
    expect(Math.abs(rock.dx)).toBeGreaterThan(0);
    expect(Math.abs(rock.rot)).toBeLessThan(0.08);
    expect(rock.sx).toBeGreaterThan(1);
    expect(rock.sy).toBeLessThanOrEqual(1);
  });

  it("stops when playback stops", () => {
    initNowPlaying(false, 120);
    setNowPlaying(false);
    expect(musicRock("idle")).toEqual({ rot: 0, dx: 0, dy: 0, sx: 1, sy: 1 });
  });
});

describe("MMART rhythm: wiring", () => {
  it("applies the rock inside the body transform", () => {
    expect(draw).toContain("musicRock(s.state)");
    expect(draw).toContain("dyn.rot + rock.rot");
    expect(draw).toContain("dyn.dy + rock.dy");
  });

  it("draws the click pulse after the body", () => {
    const tap = readFileSync("src/modules/webui/assets/js/mascot-tap-draw.ts", "utf8");
    expect(draw).toContain("drawTap(ctx, bx, by, u, col, s.tap)");
    expect(tap).toContain("ctx.arc(");
    expect(tap).toContain("PARTICLES");
  });

  it("fires the pulse only for clicks on the mascot", () => {
    expect(loader).toContain('target.closest(".mdl")');
    expect(loader).toContain("mascotPokeAll(onFace)");
  });

  it("is disabled under prefers-reduced-motion", () => {
    expect(music).toContain("prefers-reduced-motion: reduce");
    expect(music).toContain("if (mix <= 0.001 || reduced()");
  });

  it("binds tap-sync to a double click on the mascot", () => {
    expect(loader).toContain("dblclick");
    expect(loader).toContain("tapSync()");
    expect(loader).toContain('closest(".mdl")');
  });
});
