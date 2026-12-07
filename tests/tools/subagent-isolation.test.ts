import { describe, it, expect } from "vitest";
import { resolveSubagentIsolation } from "../../src/tools/subagent-isolation";
import { subagentTool } from "../../src/tools/subagent";
import type { ExpertConfig } from "../../src/config/types-experts";

const expert = (over: Partial<ExpertConfig> = {}): ExpertConfig => ({
  tool_tags: ["file"],
  ...over,
});

describe("resolveSubagentIsolation", () => {
  it("no isolation by default", () => {
    expect(resolveSubagentIsolation(undefined, undefined)).toEqual({ isolation: undefined });
  });

  it("explicit worktree wins", () => {
    expect(resolveSubagentIsolation("worktree", undefined)).toEqual({ isolation: "worktree" });
  });

  it("expert isolation applies when the call does not override it", () => {
    expect(resolveSubagentIsolation(undefined, expert({ isolation: "worktree" }))).toEqual({
      isolation: "worktree",
    });
  });

  it("unknown explicit mode is rejected, not silently ignored", () => {
    const result = resolveSubagentIsolation("sandbox", expert({ isolation: "worktree" }));
    expect(result.error).toContain("sandbox");
    expect(result.isolation).toBeUndefined();
  });

  it("expert with no isolation stays unisolated", () => {
    expect(resolveSubagentIsolation(undefined, expert({ model: "qwen" }))).toEqual({
      isolation: undefined,
    });
  });
});

describe("subagent tool contract", () => {
  it("declares isolation as a worktree-only enum", () => {
    const props = subagentTool.parameters as {
      properties: Record<string, { type?: string; enum?: string[] }>;
    };
    expect(props.properties.isolation?.type).toBe("string");
    expect(props.properties.isolation?.enum).toEqual(["worktree"]);
  });

  it("does not make isolation required", () => {
    const params = subagentTool.parameters as { required: string[] };
    expect(params.required).not.toContain("isolation");
  });
});
