import { describe, it, expect, vi } from "vitest";
import { ToolExecutor } from "../../src/tools/executor";
import { ToolRegistry } from "../../src/tools/registry";
import type { ToolContext, ToolDefinition } from "../../src/tools/types";

/** W2.6 — теги ограничивают исполнение, а не только схему (INV-11). */
describe("ToolExecutor tag enforcement (INV-11)", () => {
  function makeExecutor(
    activeToolTags: string[],
    toolOverrides?: ToolContext["toolOverrides"],
    config: Record<string, unknown> = {},
  ): ToolExecutor {
    const ctx = {
      config: config as any,
      baseDir: process.cwd(),
      activeToolTags,
      toolOverrides,
      logger: {
        info: vi.fn(),
        error: vi.fn(),
        warn: vi.fn(),
        debug: vi.fn(),
        logToolCall: vi.fn(),
        logToolOutput: vi.fn(),
      } as any,
    } as ToolContext;
    return new ToolExecutor(registry, ctx, { getAllPlugins: () => [] });
  }

  const registry = new ToolRegistry();
  const handler = vi.fn(async () => ({ success: true, output: "ok" }));

  function register(def: Partial<ToolDefinition> & { name: string }): void {
    registry.upsert(
      {
        description: "d",
        parameters: { type: "object", properties: {} },
        security: { caps: [] },
        handler,
        ...def,
      } as ToolDefinition,
      "core",
    );
  }

  register({ name: "tagged", tags: ["file"] });
  register({ name: "untagged" });
  register({ name: "structural", tags: ["code"], alwaysOn: true });
  register({ name: "context", tags: ["experimental"] });

  it("blocks a tool outside the active tag set before the handler runs", async () => {
    handler.mockClear();
    const result = await makeExecutor(["file"]).execute({ id: "1", name: "untagged", arguments: {} });
    expect(result.success).toBe(false);
    expect(result.output).toContain("tag");
    expect(handler).not.toHaveBeenCalled();
  });

  it("allows a tool matching an active tag", async () => {
    const result = await makeExecutor(["file"]).execute({ id: "1", name: "tagged", arguments: {} });
    expect(result.success).toBe(true);
  });

  it("always keeps alwaysOn tools regardless of tags", async () => {
    const result = await makeExecutor(["file"]).execute({ id: "1", name: "structural", arguments: {} });
    expect(result.success).toBe(true);
  });

  it("treats an empty tag set as legacy 'all tools'", async () => {
    const result = await makeExecutor([]).execute({ id: "1", name: "untagged", arguments: {} });
    expect(result.success).toBe(true);
  });

  it("lets a manual override enable a tool outside the active tags", async () => {
    const exec = makeExecutor(["file"], { enabled: ["untagged"] });
    const result = await exec.execute({ id: "1", name: "untagged", arguments: {} });
    expect(result.success).toBe(true);
    expect(exec.getToolDefinitions(["file"]).map((t) => t.name)).toContain("untagged");
  });

  it("lets a manual override disable an alwaysOn tool", async () => {
    const exec = makeExecutor(["file"], { disabled: ["structural"] });
    const result = await exec.execute({ id: "1", name: "structural", arguments: {} });
    expect(result.success).toBe(false);
    expect(result.output).toContain("disabled");
    expect(exec.getToolDefinitions(["file"]).map((t) => t.name)).not.toContain("structural");
  });

  it("does not tag-block an enabled experimental tool (W2)", async () => {
    // `applyToolSelection` показывает его вне тегов; исполнение не должно
    // отвечать `tags_blocked`.
    const exec = makeExecutor(
      ["file"],
      undefined,
      { experimental: { contextEditing: true } },
    );
    const result = await exec.execute({ id: "1", name: "context", arguments: {} });
    expect(result.success).toBe(true);
  });

  it("still blocks an experimental tool when the flag is off", async () => {
    const result = await makeExecutor(["file"]).execute({ id: "1", name: "context", arguments: {} });
    expect(result.success).toBe(false);
    expect(result.output).not.toContain("tag");
  });
});
