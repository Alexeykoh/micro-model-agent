import { describe, it, expect } from "vitest";
import { join } from "node:path";
import {
  createSubagentWorktree,
  removeSubagentWorktree,
  subagentWorktreeDir,
  type WorktreeGit,
} from "../../src/tools/subagent-worktree";
import { subagentTool } from "../../src/tools/subagent";

const gitOk: WorktreeGit = async () => ({ ok: true });
const gitFail: WorktreeGit = async () => ({ ok: false, stderr: "fatal: already exists" });

describe("subagentWorktreeDir", () => {
  it("places worktrees under the isolated config dir", () => {
    expect(subagentWorktreeDir("run-1", "C:/cfg")).toBe(
      join("C:/cfg", "subagent-worktrees", "run-1"),
    );
  });
});

describe("createSubagentWorktree", () => {
  it("creates a detached worktree from HEAD via argv, no shell options", async () => {
    const calls: string[][] = [];
    const git: WorktreeGit = async (_cwd, argv) => {
      calls.push(argv);
      return { ok: true };
    };
    const result = await createSubagentWorktree({
      baseDir: "/repo",
      runId: "run-1",
      configDir: "C:/cfg",
      git,
    });
    expect(result).toEqual({ ok: true, path: join("C:/cfg", "subagent-worktrees", "run-1") });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      "worktree",
      "add",
      "--detach",
      join("C:/cfg", "subagent-worktrees", "run-1"),
      "HEAD",
    ]);
    expect(calls[0].some((a) => ["-C", "--git-dir", "--work-tree", "-c"].includes(a))).toBe(false);
  });

  it("fails closed with the git reason — never falls back to the shared workspace", async () => {
    const result = await createSubagentWorktree({
      baseDir: "/repo",
      runId: "run-1",
      configDir: "C:/cfg",
      git: gitFail,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("already exists");
  });

  it("surfaces a jail block as the reason", async () => {
    const result = await createSubagentWorktree({
      baseDir: "/repo",
      runId: "run-1",
      configDir: "C:/cfg",
      git: async () => ({ ok: false, blocked: "-C is not allowed" }),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("-C is not allowed");
  });
});

describe("removeSubagentWorktree", () => {
  it("removes with --force and reports success", async () => {
    const calls: string[][] = [];
    const result = await removeSubagentWorktree({
      baseDir: "/repo",
      path: "C:/cfg/subagent-worktrees/run-1",
      git: async (_cwd, argv) => {
        calls.push(argv);
        return { ok: true };
      },
    });
    expect(result).toEqual({ ok: true });
    expect(calls[0]).toEqual([
      "worktree",
      "remove",
      "--force",
      "C:/cfg/subagent-worktrees/run-1",
    ]);
  });

  it("returns the cleanup reason instead of silently succeeding", async () => {
    const result = await removeSubagentWorktree({
      baseDir: "/repo",
      path: "C:/cfg/subagent-worktrees/run-1",
      git: gitFail,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("already exists");
  });
});

describe("subagent isolation integration", () => {
  it("runs the child in the worktree and removes it afterwards", async () => {
    const calls: string[][] = [];
    const git: WorktreeGit = async (_cwd, argv) => {
      calls.push(argv);
      return { ok: true };
    };
    let childBaseDir: string | undefined;
    const ctx = {
      config: {
        contextWindow: 32768,
        contextBudget: { systemPrompt: 0.25, responseReserve: 0.12, compactionThreshold: 0.75 },
        subagent: {},
      },
      baseDir: "/repo",
      sessionId: "ses_wt_test",
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      llmProvider: { chat: async function* () {}, countTokens: () => 1 },
      toolExecutor: {
        getRegistry: () => ({ getByTags: () => [] }),
        getScope: () => undefined,
        setScope: () => {},
        setActiveToolTags: () => {},
        setRecursionDepth: () => {},
      },
      worktreeGit: git,
      agentFactory: (deps: { baseDir: string }) => {
        childBaseDir = deps.baseDir;
        return {
          run: async () => ({ success: true, text: "ok", iterationCount: 1, toolCalls: [] }),
          shutdown: () => {},
        };
      },
    } as never;

    const result = await subagentTool.handler(ctx, { task: "do work", isolation: "worktree" });
    expect(result.success).toBe(true);
    expect(childBaseDir).toBeDefined();
    expect(childBaseDir).toContain("subagent-worktrees");
    expect(childBaseDir).not.toBe("/repo");
    expect(calls.map((c) => c[0])).toEqual(["worktree", "worktree"]);
    expect(calls[1]).toContain("remove");
  });

  it("refuses to spawn when worktree creation fails", async () => {
    let spawned = false;
    const ctx = {
      config: {
        contextWindow: 32768,
        contextBudget: { systemPrompt: 0.25, responseReserve: 0.12, compactionThreshold: 0.75 },
        subagent: {},
      },
      baseDir: "/repo",
      sessionId: "ses_wt_fail",
      logger: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} },
      llmProvider: { chat: async function* () {}, countTokens: () => 1 },
      toolExecutor: {
        getRegistry: () => ({ getByTags: () => [] }),
        getScope: () => undefined,
        setScope: () => {},
        setActiveToolTags: () => {},
        setRecursionDepth: () => {},
      },
      worktreeGit: gitFail,
      agentFactory: () => {
        spawned = true;
        return { run: async () => ({ success: true, text: "ok" }) };
      },
    } as never;

    const result = await subagentTool.handler(ctx, { task: "do work", isolation: "worktree" });
    expect(result.success).toBe(false);
    expect(result.output).toContain("worktree add failed");
    expect(spawned).toBe(false);
  });
});
