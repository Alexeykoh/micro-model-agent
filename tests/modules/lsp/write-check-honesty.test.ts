import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import {
  runPreWriteCheck,
  runWriteCheck,
  type WriteCheckDeps,
} from "../../../src/modules/lsp/write-check";
import type { LspClient } from "../../../src/modules/lsp/client";
import type { ToolCall, ToolContext, ToolResult } from "../../../src/tools/types";

let dir = "";
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-write-honesty-"));
  writeFileSync(join(dir, "a.ts"), "const a = 1;\n", "utf-8");
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function diag(message: string) {
  return {
    severity: 1,
    message,
    range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
  };
}

function deps(
  check: { diagnostics: ReturnType<typeof diag>[]; inconclusive: boolean; unverified?: boolean },
  logs: Array<{ msg: string; meta?: Record<string, unknown> }> = [],
): WriteCheckDeps {
  const client = {
    isWarm: () => true,
    warmup: async () => {},
    checkFile: async () => check,
    checkContent: async () => check,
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
    log: (msg, meta) => {
      logs.push({ msg, meta });
    },
  };
}

const writeCall = (): ToolCall =>
  ({ id: "c1", name: "write_file", arguments: { path: "a.ts", content: "const a = 1;\n" } }) as ToolCall;
const ctx = (): ToolContext => ({ baseDir: dir }) as ToolContext;
const result = (): ToolResult => ({ success: true, output: "written" }) as ToolResult;

describe("LSP write-check honesty", () => {
  it("H1: alias/index-lag errors are reported as unverified, not as hard errors", async () => {
    const d = deps({
      diagnostics: [diag("Cannot find module '@/lib/foo' or its corresponding type declarations.")],
      inconclusive: false,
    });
    const r = result();
    await runWriteCheck(d, ctx(), writeCall(), r);
    expect(r.output).toContain("unverified");
    expect(r.output).not.toContain("[LSP errors]:\n");
  });

  it("H2: diagnostics from a provisional push are marked unverified", async () => {
    const d = deps({
      diagnostics: [diag("Type 'string' is not assignable to type 'number'.")],
      inconclusive: false,
      unverified: true,
    });
    const r = result();
    await runWriteCheck(d, ctx(), writeCall(), r);
    expect(r.output).toContain("unverified");
  });

  it("H3: pre-write logs inconclusive instead of silently treating it as clean", async () => {
    const logs: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
    const d = deps({ diagnostics: [], inconclusive: true }, logs);
    expect(await runPreWriteCheck(d, ctx(), writeCall())).toBeNull();
    expect(logs.some((l) => l.meta?.op === "pre_write_check_inconclusive")).toBe(true);
  });

  it("H4: an empty provisional post-write result is not reported as clean", async () => {
    const d = deps({ diagnostics: [], inconclusive: false, unverified: true });
    const r = result();
    await runWriteCheck(d, ctx(), writeCall(), r);
    expect(r.output).toContain("provisional");
    expect(r.output).not.toContain("[LSP errors]:");
  });

  it("H5: unused-declaration diagnostics do not block a write draft", async () => {
    const unused = {
      severity: 1,
      code: 6133,
      message: "'useMemo' is declared but its value is never read.",
      range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
    };
    const d = deps({ diagnostics: [unused], inconclusive: false });
    expect(await runPreWriteCheck(d, ctx(), writeCall())).toBeNull();
  });

  it("H6: resolved baseUrl and custom path-alias imports are not shown as unverified", async () => {
    mkdirSync(join(dir, "src", "lib"), { recursive: true });
    writeFileSync(join(dir, "src", "lib", "foo.ts"), "export const foo = 1;\n", "utf-8");
    writeFileSync(
      join(dir, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          baseUrl: ".",
          paths: { "@components/*": ["./src/lib/*"] },
        },
      }),
      "utf-8",
    );
    const d = deps({
      diagnostics: [
        diag('Cannot find module "src/lib/foo" or its corresponding type declarations.'),
        diag('Cannot find module "@components/foo" or its corresponding type declarations.'),
      ],
      inconclusive: false,
    });
    const r = result();
    await runWriteCheck(d, ctx(), writeCall(), r);
    expect(r.output).toBe("written");
  });
});
