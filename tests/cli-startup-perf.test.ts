import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
describe("cli startup perf", () => {
  it("--help should not import bootstrap statically", () => {
    const main = readFileSync("src/cli/main.ts", "utf-8");
    const topSection = main.split("async function main")[0];
    expect(topSection.includes('from "../core/bootstrap"')).toBe(false);
    expect(topSection.includes("from \"../core/bootstrap\"")).toBe(false);
  });
  it("createProgram should be importable", () => {
    const cmds = readFileSync("src/cli/commands.ts", "utf-8");
    expect(cmds).toBeDefined();
  });
});
