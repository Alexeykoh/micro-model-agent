import { describe, it, expect } from "vitest";
import { loadAssets } from "../src/modules/webui/assets";
import { getFlatDicts } from "../src/i18n/index";
import {
  MAX_BET,
  MIN_BET,
  PAYOUT,
  REEL,
  START_BALANCE,
  SYMBOLS,
  VISUAL_STRIP,
  applySpin,
  canSpin,
  clampBet,
  multiplier,
  payout,
  spinReels,
  stripAt,
  visualTarget,
} from "../src/modules/webui/assets/js/games/slot/logic.ts";

const a = loadAssets();
const js = Object.values(a.jsModules ?? {}).join("\n");

describe("mascot games picker", () => {
  it("opens the registry-backed menu from the composer mascot", () => {
    const composer = a.jsModules?.["js/composer-face.js"] ?? "";
    expect(composer).toContain('from "./games/index.js"');
    expect(composer).toContain("openGamesMenu()");
    expect(composer).toContain("web.games.tab");
  });

  it("registers games as modules instead of hard-coding them in the menu", () => {
    const registry = a.jsModules?.["js/games/registry.js"] ?? "";
    const entries = a.jsModules?.["js/games/index.js"] ?? "";
    const menu = a.jsModules?.["js/games/menu.js"] ?? "";
    expect(registry).toContain("export function registerGame");
    expect(registry).toContain("export function listGames");
    expect(entries).toContain('from "./flight.js"');
    expect(entries).toContain('from "./slot/index.js"');
    expect(entries).toContain('id: "flight"');
    expect(entries).toContain('id: "slot"');
    expect(menu).toContain("listGames()");
    expect(menu).not.toContain("openSlot()");
    expect(menu).not.toContain("openGame()");
  });

  it("is a keyboard-driven themed modal", () => {
    const menu = a.jsModules?.["js/games/menu.js"] ?? "";
    expect(menu).toContain('setAttribute("role", "dialog")');
    expect(menu).toContain('setAttribute("aria-modal", "true")');
    expect(menu).toContain('e.key === "Escape"');
    expect(menu).toContain("closeGamesMenu()");
    expect(menu).toContain("game-card");
    expect(a.css).toContain(".games-grid {");
    expect(a.css).toContain(".game-top .game-close");
    expect(a.css).toContain("margin-left: auto");
    expect(a.css).toContain(".game-card:hover");
    expect(a.css).toContain("min-height: 92px");
    expect(a.css).toContain("min-height: 3em");
  });

  it("uses the flight game's pixel mascot to pull the lever before the reels spin", () => {
    const slot = a.jsModules?.["js/games/slot/index.js"] ?? "";
    const view = a.jsModules?.["js/games/slot/view.js"] ?? "";
    const scene = a.jsModules?.["js/games/slot/scene.js"] ?? "";
    const flightScene = a.jsModules?.["js/games/flight/scene.js"] ?? "";
    expect(view).toContain("slot-lever");
    expect(view).not.toContain("slot-mascot-canvas");
    expect(flightScene).toContain("export function drawMascotAt");
    expect(scene).toContain("drawMascotAt(");
    expect(scene).toContain("drawMascotAt(ctx, p, x, y, state.mascotPhase, 1.3, false, mood)");
    expect(scene).not.toContain("armY");
    expect(scene).toContain("KNOB_TOP - 26");
    expect(scene).toContain("knobY(state.pull) - 26");
    expect(scene).toContain("LEVER_X");
    expect(slot).toContain("pullStart = Date.now()");
    expect(slot).toContain('phase = "pull"');
    expect(slot).toContain('phase = "spin"');
    expect(slot).toContain("schedule(finish, FINISH_MS)");
    expect(a.css).toContain("prefers-reduced-motion: reduce");
    expect(scene).toContain("drawScene");
    expect(scene).toContain("WIN_X");
    // The existing pixel-art rules still hold for the new canvas.
    expect(a.css).toContain("image-rendering: pixelated");
  });

  it("rolls the reels through a strip with easing and staggered stops", () => {
    const slot = a.jsModules?.["js/games/slot/index.js"] ?? "";
    const scene = a.jsModules?.["js/games/slot/scene.js"] ?? "";
    expect(js).toContain("VISUAL_STRIP");
    expect(scene).toContain("stripAt(");
    expect(scene).toContain("const SYMBOL_H = 72");
    expect(scene).toContain("y + 24 <= WIN_Y");
    expect(scene).toContain("base - 2");
    expect(slot).toContain("visualTarget(");
    expect(slot).toContain("TRAVEL_MIN");
    expect(slot).toContain("rollFrom = [...roll]");
    expect(slot).toContain("rollTo = rollFrom.map");
    expect(slot).toContain("1 - Math.pow(1 - u, 3)");
    expect(slot).toContain("STOP_MS");
    expect(slot).toContain("Math.exp(-since / 90)");
  });

  it("animates the wait while reels are spinning", () => {
    const slot = a.jsModules?.["js/games/slot/index.js"] ?? "";
    const scene = a.jsModules?.["js/games/slot/scene.js"] ?? "";
    expect(slot).toContain('view.root.classList.add("spinning")');
    expect(slot).toContain('view.root.classList.remove("spinning")');
    expect(scene).toContain("waitLights(");
    expect(scene).toContain("Math.floor(state.time * 12) % 4");
    expect(scene).toContain("Math.sin(state.time * 7) * 3");
    expect(a.css).toContain(".slot-overlay.spinning .slot-status::after");
    expect(a.css).toContain("@keyframes slotWait");
    const plates = scene.lastIndexOf("px(ctx, 16, H - 26");
    const actor = scene.lastIndexOf("mascot(ctx, p, state)");
    expect(actor).toBeGreaterThan(plates);
  });

  it("uses one of three random losing animations with a mascot mood", () => {
    const slot = a.jsModules?.["js/games/slot/index.js"] ?? "";
    const scene = a.jsModules?.["js/games/slot/scene.js"] ?? "";
    const flight = a.jsModules?.["js/games/flight/scene.js"] ?? "";
    expect(slot).toContain("loseMood = 1 + Math.floor(Math.random() * 3)");
    expect(slot).toContain("LOSE_KEYS");
    expect(slot).toContain("mascotPhase,\n      loseMood");
    expect(scene).toContain('loseMood === 1 ? "error"');
    expect(scene).toContain('loseMood === 2 ? "warning"');
    expect(scene).toContain('loseMood === 3 ? "sad"');
    expect(scene).toContain("loseEffect(");
    expect(flight).toContain('mood === "error"');
    expect(flight).toContain('mood === "warning"');
    expect(flight).toContain('mood === "sad"');
    expect(flight).toContain("Math.round(UNIT * scale)");
  });

  it("plays slot sounds for the lever, the roll, each stop and the result", () => {
    const slot = a.jsModules?.["js/games/slot/index.js"] ?? "";
    const sound = a.jsModules?.["js/games/slot/sound.js"] ?? "";
    expect(sound).toContain("resolveSoundPrefs");
    expect(sound).toContain("new window.AudioContext");
    expect(sound).toContain("prefs.enabled");
    expect(sound).toContain("prefs.volume <= 0");
    for (const cue of ["lever", "roll", "stop", "win", "lose", "refill"]) {
      expect(sound).toContain(`${cue}: [`);
    }
    for (const cue of ["lever", "roll", "stop", "refill"]) {
      expect(slot).toContain(`playSlotSound("${cue}")`);
    }
    expect(slot).toContain('playSlotSound(win > 0 ? "win" : "lose")');
  });

  it("offers a virtual chip top-up", () => {
    const view = a.jsModules?.["js/games/slot/view.js"] ?? "";
    const slot = a.jsModules?.["js/games/slot/index.js"] ?? "";
    expect(view).toContain("slot-refill");
    expect(view).toContain("onRefill");
    expect(slot).toContain("onRefill: refill");
    expect(slot).toContain("function refill()");
    expect(slot).toContain("balance = START_BALANCE");
    expect(a.css).toContain(".slot-refill");
  });

  it("starts with a full balance when storage is empty", () => {
    const slot = a.jsModules?.["js/games/slot/index.js"] ?? "";
    expect(slot).toContain("raw === null");
    expect(slot).toContain("START_BALANCE");
    expect(slot).toContain("saveBalance(balance)");
  });

  it("has copy in both locales", () => {
    const dicts = getFlatDicts();
    for (const key of [
      "web.games.tab",
      "web.games.title",
      "web.games.close",
      "web.games.flight",
      "web.games.flight_hint",
      "web.games.slot",
      "web.games.slot_hint",
      "web.slot.title",
      "web.slot.balance",
      "web.slot.bet",
      "web.slot.bet_less",
      "web.slot.bet_more",
      "web.slot.spin",
      "web.slot.lever",
      "web.slot.ready",
      "web.slot.pull",
      "web.slot.spinning",
      "web.slot.win",
      "web.slot.lose",
      "web.slot.lose.error",
      "web.slot.lose.warning",
      "web.slot.lose.sad",
      "web.slot.no_credits",
      "web.slot.refill",
      "web.slot.refilled",
      "web.slot.close",
      "web.slot.sym.mmart",
      "web.slot.sym.gear",
      "web.slot.sym.star",
      "web.slot.sym.diamond",
      "web.slot.sym.bulb",
    ]) {
      expect(typeof dicts.en[key], `${key} (en)`).toBe("string");
      expect(typeof dicts.ru[key], `${key} (ru)`).toBe("string");
    }
  });
});

describe("match3 presentation scaffolding", () => {
  it("draws pixel tiles and uses the shared theme palette and mascot", () => {
    const gems = a.jsModules?.["js/games/match3/gems.js"] ?? "";
    const scene = a.jsModules?.["js/games/match3/scene.js"] ?? "";
    expect(gems).toContain("export function drawGem");
    expect(gems).toContain("export function drawSpecialBadge");
    expect(scene).toContain("from \"../flight/scene.js\"");
    expect(scene).toContain("drawMascotAt(");
    expect(scene).toContain("readPalette()");
    expect(scene).toContain("export const W = 364");
    expect(scene).toContain("export const H = 420");
    expect(scene).toContain("const BOARD_X = 28");
    expect(scene).toContain("const BOARD_Y = 64");
    expect(scene).toContain("const CELL = 44");
    expect(scene).toContain("SIZE");
    expect(scene).toContain("wave.before");
    expect(scene).toContain("wave.after");
    expect(scene).toContain("state.mascot.mood");
    expect(scene).toContain("state.mascot.hop");
    expect(scene).toContain("fx.swap");
    expect(gems).toContain("export function drawGem(ctx, x, y, tile, p, time = 0)");
    expect(gems).toContain("specialColor(");
    expect(gems).toContain("ctx.globalAlpha");
    expect(scene).toContain("tile.special !== \"none\"");
    // The emerald is a full faceted diamond, not a four-point cross.
    expect(gems).toContain("box(0, 3, p.green, 9)");
    expect(gems).toContain("box(5, 3, p.bg, 1, 3)");
  });
});

describe("match3 modal scaffolding", () => {
  it("has copy in both locales", () => {
    const dicts = getFlatDicts();
    for (const key of [
      "web.games.match3",
      "web.games.match3_hint",
      "web.match3.title",
      "web.match3.score",
      "web.match3.moves",
      "web.match3.best",
      "web.match3.ready",
      "web.match3.swap",
      "web.match3.combo",
      "web.match3.combo_shout",
      "web.match3.shuffle",
      "web.match3.over",
      "web.match3.invalid",
      "web.match3.new_best",
      "web.match3.restart",
      "web.match3.close",
    ]) {
      expect(typeof dicts.en[key], `${key} (en)`).toBe("string");
      expect(typeof dicts.ru[key], `${key} (ru)`).toBe("string");
    }
    expect(dicts.en["web.match3.combo"]).toContain("{chain}");
    expect(dicts.ru["web.match3.combo"]).toContain("{chain}");
    expect(dicts.en["web.match3.combo_shout"]).toContain("{chain}");
    expect(dicts.ru["web.match3.combo_shout"]).toContain("{chain}");
  });

  it("has a themed modal shell and an icon", () => {
    const view = a.jsModules?.["js/games/match3/view.js"] ?? "";
    expect(view).toContain("game-overlay");
    expect(view).toContain("match3-stage");
    expect(view).toContain('setAttribute("role", "dialog")');
    expect(view).toContain('setAttribute("aria-modal", "true")');
    expect(view).toContain("aria-live");
    expect(a.css).toContain(".match3-overlay");
    expect(a.css).toContain(".match3-stage");
    expect(a.css).toContain(".match3-stat");
    expect(a.css).toContain("aspect-ratio:364/420");
    expect(a.css).toContain("width:min(600px,96vw)");
    expect(a.jsModules?.["js/icons.js"] ?? "").toContain("match3:");
  });
});

describe("match3 registration", () => {
  it("registers the game through the shared registry", () => {
    const entries = a.jsModules?.["js/games/index.js"] ?? "";
    const loop = a.jsModules?.["js/games/match3/index.js"] ?? "";
    const keyboard = a.jsModules?.["js/games/match3/keyboard.js"] ?? "";
    const sound = a.jsModules?.["js/games/match3/sound.js"] ?? "";
    expect(entries).toContain('from "./match3/index.js"');
    expect(entries).toContain("openMatch3");
    expect(entries).toContain('id: "match3"');
    expect(loop).toContain("export function openMatch3");
    expect(loop).toContain("playMove(");
    expect(loop).toContain("react(");
    expect(keyboard).toContain('e.key === "Escape"');
    expect(sound).toContain("export function playMatch3Sound");
    const menu = a.jsModules?.["js/games/menu.js"] ?? "";
    expect(menu).not.toContain("openMatch3()");
  });
});

describe("match3 combo feedback", () => {
  it("shows a COMBO banner, hops the mascot and scales the sound with the chain", () => {
    const banner = a.jsModules?.["js/games/match3/banner.js"] ?? "";
    const scene = a.jsModules?.["js/games/match3/scene.js"] ?? "";
    const sound = a.jsModules?.["js/games/match3/sound.js"] ?? "";
    const loop = a.jsModules?.["js/games/match3/index.js"] ?? "";
    const feedback = a.jsModules?.["js/games/match3/feedback.js"] ?? "";
    expect(banner).toContain("export function drawCombo");
    expect(banner).toContain("COMBO");
    expect(scene).toContain("drawCombo(");
    expect(scene).toContain("BOARD_Y - 22");
    expect(scene).toContain("state.combo");
    expect(sound).toContain("level = 1");
    expect(sound).toContain("1 + (level - 1) * 0.08");
    expect(loop).toContain('playMatch3Sound("combo", wave.chain)');
    expect(loop).toContain("startCombo(view, feedback, wave.chain, now)");
    expect(feedback).toContain("web.match3.combo_shout");
    expect(loop).toContain("5 + wave.chain * 2");
  });
});

describe("virtual slot rules", () => {
  it("uses only the agreed MMA-themed symbols", () => {
    const scene = a.jsModules?.["js/games/slot/scene.js"] ?? "";
    expect(SYMBOLS).toEqual(["mmart", "gear", "star", "diamond", "bulb"]);
    for (const old of ["seven", "bell", "cherry", "lemon"]) {
      expect(REEL).not.toContain(old);
      expect(scene).not.toContain(`id === "${old}"`);
    }
  });

  it("pays only when all three reels match", () => {
    expect(multiplier(["bulb", "bulb", "bulb"])).toBe(PAYOUT.bulb);
    expect(multiplier(["mmart", "mmart", "mmart"])).toBe(PAYOUT.mmart);
    expect(multiplier(["bulb", "bulb", "star"])).toBe(0);
    expect(multiplier(["gear", "star", "gear"])).toBe(0);
    expect(multiplier(["bulb", "bulb"])).toBe(0);
  });

  it("multiplies the win by the bet and clamps the bet", () => {
    expect(payout(["gear", "gear", "gear"], 3)).toBe(PAYOUT.gear * 3);
    expect(clampBet(99)).toBe(MAX_BET);
    expect(clampBet(-4)).toBe(MIN_BET);
    expect(clampBet(2.8)).toBe(2);
    expect(payout(["gear", "gear", "gear"], 99)).toBe(PAYOUT.gear * MAX_BET);
  });

  it("never overdraws the balance", () => {
    expect(canSpin(3, 5)).toBe(false);
    expect(applySpin(3, 5, ["mmart", "mmart", "mmart"])).toEqual({ balance: 3, win: 0 });
    expect(applySpin(START_BALANCE, 2, ["mmart", "mmart", "mmart"])).toEqual({
      balance: START_BALANCE - 2 + PAYOUT.mmart * 2,
      win: PAYOUT.mmart * 2,
    });
    expect(applySpin(10, 1, ["star", "bulb", "gear"])).toEqual({ balance: 9, win: 0 });
  });

  it("wraps the visual strip so a reel can roll many symbols", () => {
    expect(VISUAL_STRIP.length).toBe(REEL.length * 3);
    expect(stripAt(-1)).toBe(REEL[REEL.length - 1]);
    expect(stripAt(VISUAL_STRIP.length)).toBe(REEL[0]);
    for (let i = 0; i < 3; i++) {
      expect(stripAt(visualTarget(i, "mmart"))).toBe("mmart");
      expect(stripAt(visualTarget(i, "bulb"))).toBe("bulb");
    }
  });

  it("spins deterministically from an injected RNG and keeps every symbol reachable", () => {
    expect(spinReels(() => 0)).toEqual([REEL[0], REEL[0], REEL[0]]);
    expect(spinReels(() => 0.999999)).toEqual([REEL[REEL.length - 1], REEL[REEL.length - 1], REEL[REEL.length - 1]]);
    for (const symbol of ["mmart", "gear", "star", "diamond", "bulb"]) {
      expect(REEL).toContain(symbol);
    }
  });
});
