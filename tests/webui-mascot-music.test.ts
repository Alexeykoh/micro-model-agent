// MMART: оверлей «играет музыка» рисуется в телесной системе координат,
// три части наушников берут цвета из токенов темы, а не из цвета лица.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const draw = readFileSync("src/modules/webui/assets/js/mascot-draw.ts", "utf8");
const overlay = readFileSync("src/modules/webui/assets/js/mascot-music-draw.ts", "utf8");
const palette = readFileSync("src/modules/webui/assets/js/mascot-palette.ts", "utf8");
const css = readFileSync("src/modules/webui/assets/console.css", "utf8");

describe("MMART music overlay", () => {
  it("draws headphones inside the body transform", () => {
    const body = draw.indexOf("ctx.translate(bx, by)");
    const call = draw.indexOf("drawMusicOverlay(");
    expect(call).toBeGreaterThan(body);
    expect(call).toBeLessThan(draw.indexOf("ctx.restore();", body));
  });

  it("uses three independent theme tokens", () => {
    expect(css).toContain("--hp-cup:");
    expect(css).toContain("--hp-stem:");
    expect(css).toContain("--hp-band:");
    expect(palette).toContain('"--hp-cup"');
    expect(palette).toContain("hpCup: get(");
  });

  it("does not use the face accent for headphones", () => {
    expect(overlay).not.toContain("col.accent");
    expect(overlay).toContain("col.hpCup");
    expect(overlay).toContain("col.hpStem");
    expect(overlay).toContain("col.hpBand");
  });
});
