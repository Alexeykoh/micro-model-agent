import { describe, expect, it, vi } from "vitest";
import { enforceArgGuards, findUnresolvedPlaceholder } from "../../src/tools/executor-arg-guards";
import { ToolExecutor } from "../../src/tools/executor";
import { ToolRegistry } from "../../src/tools/registry";
import { approveTool } from "../../src/tools/approve";
import type { ToolContext, ToolDefinition } from "../../src/tools/types";

const fakeTool: ToolDefinition = {
  name: "delete_file",
  description: "d",
  parameters: { type: "object", properties: {} },
  security: { caps: [] },
  handler: async () => ({ success: true, output: "deleted" }),
};

describe("executor arg guards: unresolved DLP placeholders", () => {
  it("finds token, visible label and bracket mask forms", () => {
    expect(findUnresolvedPlaceholder("E:\\data\\.write_te<PII:3de7b61d77a6>")).toBe("<PII>");
    expect(findUnresolvedPlaceholder("‹PATH›")).toBe("<PATH>");
    expect(findUnresolvedPlaceholder("[PATH]")).toBe("<PATH>");
    expect(findUnresolvedPlaceholder("normal <div> text")).toBeNull();
  });

  it("blocks a tool call with an unresolved placeholder in nested args", () => {
    const res = enforceArgGuards(fakeTool, {
      id: "1",
      name: "delete_file",
      arguments: { path: "<PATH:5524362c9d5b>", options: [{ p: "‹PII›" }] },
    });
    expect(res?.success).toBe(false);
    expect(res?.output).toContain("<PATH>");
    expect(res?.errorMeta?.code).toBe("UNRESOLVED_PLACEHOLDER");
  });

  it("allows ordinary args and still blocks a DLP mask in write args", () => {
    expect(
      enforceArgGuards(fakeTool, { id: "1", name: "delete_file", arguments: { path: "data/a.txt" } }),
    ).toBeNull();
    const write: ToolDefinition = { ...fakeTool, name: "write_file" };
    const mask = enforceArgGuards(write, {
      id: "2",
      name: "write_file",
      arguments: { path: "a.txt", content: "TOKEN=[REDACTED]" },
    });
    expect(mask?.success).toBe(false);
  });

  it("approve with an unresolved placeholder never prompts the user", async () => {
    const registry = new ToolRegistry();
    registry.register(approveTool, "core");
    const askChoice = vi.fn(async () => [0]);
    const ctx = {
      baseDir: process.cwd(),
      config: { security: { paths: { enabled: false, denied: [], allowed: [] } } },
      promptIO: { askText: vi.fn(async () => ""), askChoice },
      logger: { info() {}, error() {}, warn() {}, debug() {}, logToolCall() {}, logToolOutput() {} },
    } as unknown as ToolContext;
    const executor = new ToolExecutor(registry, ctx, { getAllPlugins: () => [] });
    const res = await executor.execute({
      id: "call-1",
      name: "approve",
      arguments: { action: "delete file", path: "<PATH:5524362c9d5b>" },
    });
    expect(res.success).toBe(false);
    expect(res.output).toContain("placeholder");
    expect(askChoice).not.toHaveBeenCalled();
  });
});
