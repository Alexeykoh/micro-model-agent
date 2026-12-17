import { describe, it, expect } from "bun:test";
import { readFileSync } from "fs";
describe("cli startup perf", () => {
  it("--help should not import bootstrap statically", () => {
    const main = readFileSync("src/cli/main.ts", "utf-8");
    const topSection = main.split("async function main")[0];
    expect(topSection.includes('from "../core/bootstrap"')).toBe(false);
    expect(topSection.includes('from "../core/bootstrap"')).toBe(false);
  });
  it("createProgram should be async and not statically import builders", () => {
    const cmds = readFileSync("src/cli/commands.ts", "utf-8");
    expect(cmds.includes("async function createProgram")).toBe(true);
    expect(cmds.includes('from "./session-commands"')).toBe(false);
    expect(cmds.includes('from "./model-commands"')).toBe(false);
    expect(cmds.includes('import("./session-commands")')).toBe(true);
  });
});
