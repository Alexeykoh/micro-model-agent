// Uncovered web surface: best-score persistence for the match3 game. Only the
// historical best is stored (`mma-match3-best`); a bad/blocked store must not
// break the game, and the board never touches storage.
import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom();

const { loadBest, saveBest } = await import(
  "../src/modules/webui/assets/js/games/match3/storage.js"
);

const KEY = "mma-match3-best";

afterEach(() => {
  localStorage.removeItem(KEY);
});

describe("match3 best-score storage", () => {
  it("starts at zero when nothing was stored", () => {
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(loadBest()).toBe(0);
  });

  it("round-trips the best score through `mma-match3-best`", () => {
    saveBest(1234);
    expect(localStorage.getItem(KEY)).toBe("1234");
    expect(loadBest()).toBe(1234);
    // A later lower score does not erase the historical best on its own —
    // the game only calls saveBest when it beats the stored value.
    saveBest(900);
    expect(loadBest()).toBe(900);
  });

  it("rejects junk, negative and non-finite values", () => {
    for (const raw of ["junk", "-3", "", "NaN", "Infinity"]) {
      localStorage.setItem(KEY, raw);
      expect(loadBest()).toBe(0);
    }
  });

  it("floors a finite positive score", () => {
    localStorage.setItem(KEY, "12.9");
    expect(loadBest()).toBe(12);
    localStorage.setItem(KEY, "0");
    expect(loadBest()).toBe(0);
  });

  it("degrades quietly when storage is blocked", () => {
    const globals = globalThis as unknown as Record<string, unknown>;
    const original = globals.localStorage;
    const blocked = {
      getItem: () => {
        throw new Error("storage disabled");
      },
      setItem: () => {
        throw new Error("private mode");
      },
    } as unknown as Storage;
    try {
      globals.localStorage = blocked;
      expect(loadBest()).toBe(0);
      expect(() => saveBest(42)).not.toThrow();
    } finally {
      globals.localStorage = original;
    }
    expect(localStorage.getItem(KEY)).toBeNull();
  });
});

describe("match3 best-score wiring", () => {
  it("loads the best on open and persists only a new best", () => {
    const loop = readFileSync(
      new URL("../src/modules/webui/assets/js/games/match3/index.ts", import.meta.url),
      "utf-8",
    );
    expect(loop).toContain('from "./storage.js"');
    expect(loop).toContain("best = loadBest()");
    expect(loop).toContain("if (score > best)");
    expect(loop).toContain("saveBest(best)");
    expect(loop).not.toContain("localStorage.setItem");
  });
});
