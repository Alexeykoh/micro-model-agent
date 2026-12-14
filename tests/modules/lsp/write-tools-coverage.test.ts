import { describe, expect, it, beforeEach, afterEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { runPreWriteCheck, type WriteCheckDeps } from "../../../src/modules/lsp/write-check";
import type { LspClient } from "../../../src/modules/lsp/client";
import type { ToolCall, ToolContext } from "../../../src/tools/types";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-write-tools-"));
  writeFileSync(join(dir, "a.ts"), "const a = 1;\nconst b = 2;\n");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function deps(seen: string[]): WriteCheckDeps {
  const client = {
    isWarm: () => true,
    warmup: async () => {},
    checkContent: async (_file: string, content: string) => {
      seen.push(content);
      return { diagnostics: [], inconclusive: false };
    },
    checkFile: async () => ({ diagnostics: [], inconclusive: false }),
  } as unknown as LspClient;
  return {
    config: { enabled: true, timeout: 100, servers: { typescript: { command: "tsc" } } },
    client,
    health: {
      isDisabled: () => false,
      reset: () => {},
      warn: () => {},
      warmInBackground: () => {},
    } as unknown as WriteCheckDeps["health"],
    logger: null,
    log: () => {},
    existedBefore: new Map(),
  };
}

const ctx = () => ({ baseDir: dir }) as ToolContext;

describe("LSP write-tool coverage", () => {
  it("checks patch_file against the final state after all edits", async () => {
    const seen: string[] = [];
    const call = {
      id: "c1",
      name: "patch_file",
      arguments: {
        path: "a.ts",
        edits: [
          { old: "const a = 1;", new: "export const a = 1;" },
          { old: "const b = 2;", new: "export const b = 2;" },
        ],
      },
    } as ToolCall;
    expect(await runPreWriteCheck(deps(seen), ctx(), call)).toBeNull();
    expect(seen).toEqual(["export const a = 1;\nexport const b = 2;\n"]);
  });

  it("checks append_file only when final:true", async () => {
    const seen: string[] = [];
    const base = { id: "c1", name: "append_file", arguments: { path: "a.ts", content: "export const c = 3;\n" } };
    expect(await runPreWriteCheck(deps(seen), ctx(), base as ToolCall)).toBeNull();
    expect(seen).toEqual([]);
    const finalCall = { ...base, arguments: { ...base.arguments, final: true } } as ToolCall;
    expect(await runPreWriteCheck(deps(seen), ctx(), finalCall)).toBeNull();
    expect(seen[0]).toBe(`${readFileSync(join(dir, "a.ts"), "utf-8")}export const c = 3;\n`);
  });
});
