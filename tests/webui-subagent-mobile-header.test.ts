// CSS guard for the phone header of the subagent run view.
//
// Desktop keeps a single flex row and reserves 118px for the floating mascot
// grid; on a phone that leaves too little width, so the title collapses and
// status/stop wrap onto a detached line. The fix pins a two-row grid header
// and hides the floating grid inside the run view, where chips already switch
// concurrent runs. Happy-dom cannot compute layout, so the guard reads the
// stylesheet itself.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(
  new URL("../src/modules/webui/assets/styles.css", import.meta.url),
  "utf-8",
);

/** Returns every `@media (max-width: <width>px) { … }` block with its body. */
function mediaBlocks(width: number): string[] {
  const marker = `@media (max-width: ${width}px)`;
  const blocks: string[] = [];
  let at = css.indexOf(marker);
  while (at !== -1) {
    let i = css.indexOf("{", at);
    let depth = 0;
    let end = i;
    for (; i < css.length; i++) {
      if (css[i] === "{") depth++;
      else if (css[i] === "}" && --depth === 0) {
        end = i + 1;
        break;
      }
    }
    blocks.push(css.slice(at, end));
    at = css.indexOf(marker, end);
  }
  return blocks;
}

describe("subagent run view: header alignment", () => {
  it("centres the back link, title, state and stop on one line", () => {
    const rule = css.match(/\.srun-top\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/display:\s*flex/);
    expect(rule).toMatch(/align-items:\s*center/);
    expect(rule).toMatch(/flex-wrap:\s*nowrap/);
  });

  it("lets the title shrink instead of pushing status/stop to a second line", () => {
    const rule = css.match(/\.srun-title\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toMatch(/flex:\s*1 1 auto/);
    expect(rule).toMatch(/max-width:\s*none/);
  });

  it("never paints an empty mascot-grid capsule", () => {
    expect(css).toMatch(/\.srun-grid:empty\s*\{\s*display:\s*none/);
  });
});

describe("subagent run view: phone header", () => {
  const block = mediaBlocks(760).find((b) => b.includes(".srun-top"));

  it("defines the phone override for the run header", () => {
    expect(block).toBeDefined();
  });

  it("lays the header out as two explicit rows (controls, then face+title)", () => {
    expect(block).toMatch(/\.srun-top\s*\{[^}]*display:\s*grid/);
    expect(block).toMatch(
      /grid-template-areas:\s*"back back state stop"\s*"face title title title"/,
    );
    expect(block).toMatch(/\.srun-back\s*\{[^}]*grid-area:\s*back/);
    expect(block).toMatch(/\.srun-state\s*\{[^}]*grid-area:\s*state/);
    expect(block).toMatch(/\.srun-stop\s*\{[^}]*grid-area:\s*stop/);
  });

  it("drops the reserved mascot-grid width and lets the title use the row", () => {
    expect(block).toMatch(/\.srun-top\s*\{[^}]*padding:\s*4px 0 8px/);
    expect(block).toMatch(/\.srun-title\s*\{[^}]*max-width:\s*none/);
    expect(block).toMatch(/\.srun-chips\s*\{[^}]*padding-right:\s*0/);
  });

  it("hides the floating mascot grid inside the run view and enlarges stop", () => {
    expect(block).toMatch(/\.chat\.srun-open \.srun-grid\s*\{\s*display:\s*none/);
    expect(block).toMatch(/\.srun-stop\s*\{[^}]*width:\s*32px[^}]*height:\s*32px/);
  });
});
