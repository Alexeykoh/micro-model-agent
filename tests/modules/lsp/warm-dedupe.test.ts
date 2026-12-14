import { describe, expect, it } from "vitest";
import { LspHealth } from "../../../src/modules/lsp/health";
import { warmInBackground } from "../../../src/modules/lsp/warm-target";
import type { LspClient } from "../../../src/modules/lsp/client";

describe("LSP warmup dedupe", () => {
  it("logs warm_start once while a warmup is in flight and dedupes per project root", async () => {
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const warmed: string[] = [];
    const logs: string[] = [];
    const health = new LspHealth();
    const client = {
      warmup: async (_server: unknown, root: string) => {
        warmed.push(root);
        await pending;
      },
    } as unknown as LspClient;
    const deps = { client, health, logger: null, log: (msg: string) => logs.push(msg) };
    const target = {
      fullPath: "/repo/a.ts",
      serverConfig: { command: "ts-ls", args: [] },
      key: "ts-ls:",
      projectRoot: "/repo",
    };
    warmInBackground(deps, target);
    warmInBackground(deps, target);
    warmInBackground(deps, { ...target, projectRoot: "/other" });
    expect(logs.filter((l) => l.startsWith("LSP warm start:")).length).toBe(2);
    expect(warmed).toEqual(["/repo", "/other"]);
    release();
  });
});
