import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readMmaVersionFrom } from "../../src/core/version";

describe("readMmaVersionFrom", () => {
  it("prefers the nearest package.json over a parent workspace package.json", () => {
    const parent = mkdtempSync(join(tmpdir(), "mma-version-"));
    try {
      writeFileSync(join(parent, "package.json"), JSON.stringify({ version: "1.0.0" }));
      const project = join(parent, "project");
      const dist = join(project, "dist");
      mkdirSync(dist, { recursive: true });
      writeFileSync(join(project, "package.json"), JSON.stringify({ version: "0.27.5" }));
      expect(readMmaVersionFrom(dist)).toBe("0.27.5");
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("falls back to the grandparent package.json for src/core layout", () => {
    const root = mkdtempSync(join(tmpdir(), "mma-version-src-"));
    try {
      const here = join(root, "src", "core");
      mkdirSync(here, { recursive: true });
      writeFileSync(join(root, "package.json"), JSON.stringify({ version: "0.27.5" }));
      expect(readMmaVersionFrom(here)).toBe("0.27.5");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
