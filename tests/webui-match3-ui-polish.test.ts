// Match-3 end-of-game / combo feedback regressions. Bun does not apply the
// vitest DOM environment, so happy-dom is wired explicitly.
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom();
const { I18N } = await import("../src/modules/webui/assets/js/i18n.js");
const { buildView, paintMatch3 } = await import("../src/modules/webui/assets/js/games/match3/view.js");
const {
  COMBO_HOLD_MS,
  announce,
  comboProgress,
  comboWait,
  createFeedback,
  resetFeedback,
  settle,
  startCombo,
} = await import("../src/modules/webui/assets/js/games/match3/feedback.js");
const { getFlatDicts } = await import("../src/i18n/index.js");

beforeEach(() => {
  document.body.innerHTML = "";
  I18N.locale = "en";
  I18N.dicts = {
    en: {
      "web.match3.title": "MMART match-3",
      "web.match3.score": "score",
      "web.match3.ready": "ready",
      "web.match3.over": "game over",
      "web.match3.over_title": "Game over",
      "web.match3.restart": "Play again",
      "web.match3.close": "close the game",
      "web.match3.combo_shout": "COMBO ×{chain}",
    },
    ru: {},
  };
});

const view = () => buildView({ onClose: () => {}, onRestart: () => {} });

describe("match-3 end-of-game display", () => {
  it("builds a hidden result panel that shows the final score", () => {
    const v = view();
    expect(v.over.hidden).toBe(true);
    expect(v.over.querySelector(".match3-over-title")?.textContent).toBe("Game over");
    expect(v.over.querySelector(".match3-over-note")?.textContent).toBe("game over");

    paintMatch3(v, 2240, 0, 3000);
    expect(v.overScore.textContent).toBe("2240");
    v.over.hidden = false;
    expect(v.over.hidden).toBe(false);
  });

  it("ships the new heading in both locales", () => {
    const dicts = getFlatDicts();
    expect(dicts.en["web.match3.over_title"]).toBe("Game over");
    expect(dicts.ru["web.match3.over_title"]).toBe("Игра окончена");
  });
});

describe("match-3 combo hold", () => {
  it("keeps the shout for COMBO_HOLD_MS, then fades it out", () => {
    const fb = createFeedback();
    const v = view();
    const now = 1_000;
    startCombo(v, fb, 3, now);
    expect(v.status.textContent).toBe("COMBO ×3");
    expect(COMBO_HOLD_MS).toBeGreaterThanOrEqual(1_500);
    expect(comboProgress(fb, now)).toBe(0);
    expect(comboProgress(fb, now + COMBO_HOLD_MS / 2)).toBeCloseTo(0.5, 5);
    expect(comboProgress(fb, now + COMBO_HOLD_MS)).toBeNull();
    expect(comboWait(fb, now + 100)).toBe(COMBO_HOLD_MS - 100);
  });

  it("waits out the combo before settling the status", async () => {
    const fb = createFeedback();
    const v = view();
    const timers: number[] = [];
    startCombo(v, fb, 2, 0);
    fb.combo = { chain: 2, startedAt: 0, until: 60 };
    settle(v, fb, timers, "ready", 0);
    expect(v.status.textContent).toBe("COMBO ×2");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(v.status.textContent).toBe("ready");
  });

  it("ignores a stale settlement after a newer message", async () => {
    const fb = createFeedback();
    const v = view();
    const timers: number[] = [];
    fb.combo = { chain: 2, startedAt: 0, until: 60 };
    settle(v, fb, timers, "ready", 0);
    announce(v, fb, "COMBO ×9");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(v.status.textContent).toBe("COMBO ×9");
    resetFeedback(fb);
    expect(comboWait(fb, 0)).toBe(0);
  });
});

describe("match-3 layout guards", () => {
  const css = readFileSync(new URL("../src/modules/webui/assets/styles.css", import.meta.url), "utf8");
  const scene = readFileSync(
    new URL("../src/modules/webui/assets/js/games/match3/scene.ts", import.meta.url),
    "utf8",
  );

  it("places the combo plate in the top strip, clear of the grid", () => {
    expect(scene).toContain("drawCombo(");
    expect(scene).toContain("BOARD_Y - 22");
    expect(css).toContain("aspect-ratio:364/420");
  });

  it("uses a larger game window", () => {
    const width = Number(css.match(/\.match3-overlay \.game-box \{ width:min\((\d+)px,96vw\)/)?.[1] ?? 0);
    expect(width).toBeGreaterThanOrEqual(600);
  });

  it("does not draw a focus ring around the keyboard-controlled board", () => {
    expect(css).toMatch(/\.match3-canvas:focus-visible \{ outline:none; \}/);
  });

  it("keeps the result panel hidden with the hidden attribute", () => {
    expect(css).toMatch(/\.match3-over\[hidden\] \{ display:none; \}/);
    expect(win.document.body.querySelector(".match3-overlay")).toBeNull();
  });
});
