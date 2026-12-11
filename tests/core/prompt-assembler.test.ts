import { describe, it, expect } from "vitest";
import { assembleDynamicPromptBlocks } from "../../src/core/prompt-assembler";
import { buildRunnerDynamicBlocks } from "../../src/core/bootstrap/session-runner-scope";
import { ToolRegistry } from "../../src/tools/registry";
import { PluginManager } from "../../src/modules/plugins/manager";
import { pluginCapabilitiesBlock } from "../../src/modules/plugins/capabilities-block";
import type { PromptBlock } from "../../src/core/types";

function block(content: string): PromptBlock {
  return { content, priority: "normal", essential: false, estimatedTokens: 1 };
}

/** W1.5 (INV-16): сборка промпта — одна функция; раннер делегирует ей. */
describe("PromptAssembler (W1.5, INV-16)", () => {
  const skills = { getSystemPromptBlock: () => block("skills") };
  const session = { getSystemPromptBlock: () => block("session") };
  const indexer = { getSystemPromptBlock: () => block("map") };

  it("orders blocks: model → skills → session → map → capabilities → hidden", () => {
    const registry = new ToolRegistry();
    const order = assembleDynamicPromptBlocks({
      model: "m",
      skillsModule: skills,
      sessionModule: session,
      indexerModule: indexer,
      registry,
      activeTags: [],
      capabilitiesBlock: { ...block("caps"), source: "plugins" },
    }).map((b) => b.source ?? "core");
    // Скрытых тулов нет (реестр пуст) — блок не создаётся.
    expect(order).toEqual(["core", "skills", "session", "indexer", "plugins"]);
  });

  it("puts a locked plugin tag into the essential tool contract", () => {
    const registry = new ToolRegistry();
    registry.register({
      name: "plugin__press-f-tasks__press_f_tasks_api",
      description: "pft",
      parameters: { type: "object", properties: {} },
      tags: ["plugin:press-f-tasks"],
      handler: async () => ({ success: true, output: "" }),
    });
    const blocks = assembleDynamicPromptBlocks({
      model: "m",
      skillsModule: skills,
      sessionModule: session,
      indexerModule: indexer,
      registry,
      activeTags: ["file"],
    });
    const contract = blocks.find((b) => b.label === "tool contract");
    expect(contract?.content).toContain("Plugin tools: plugin:press-f-tasks");
  });

  it("lists installed but locked plugin tools with their enable_tools tag", () => {
    const pm = new PluginManager();
    pm.register({
      name: "press-f-tasks",
      version: "1.0.0",
      description: "pft",
      provides: { tools: ["plugin__press-f-tasks__press_f_tasks_api"], hooks: [] },
    });
    const caps = pluginCapabilitiesBlock({
      pluginManager: pm,
      pluginsVisible: true,
      callableTools: new Set(),
    });
    expect(caps).not.toBeNull();
    expect(caps!.content).toContain("press-f-tasks");
    expect(caps!.content).toContain("enable_tools plugin:press-f-tasks");
    expect(caps!.content).not.toContain("No plugin tools installed yet");
  });

  it("stamps block owners and omits the hidden-tools block under an allowlist", () => {
    const registry = new ToolRegistry();
    const blocks = assembleDynamicPromptBlocks({
      model: "m",
      skillsModule: skills,
      sessionModule: session,
      indexerModule: indexer,
      registry,
      activeTags: ["file"],
      toolAllowlist: ["read_file"],
    });
    const sources = blocks.map((b) => b.source);
    expect(sources).toContain("skills");
    expect(sources).toContain("session");
    expect(sources).toContain("indexer");
    // allowlist → блок скрытых тулов не показываем.
    expect(blocks.some((b) => b.label === "hidden tools")).toBe(false);
  });

  it("runner delegates to the shared assembler (no second copy of the structure)", () => {
    const registry = new ToolRegistry();
    const pm = new PluginManager();

    const runnerBlocks = buildRunnerDynamicBlocks({
      getModel: () => "m",
      skillsModule: skills,
      sessionModule: session,
      indexerModule: indexer,
      registry,
      runnerTags: [],
      pluginManager: pm,
      getVisibleToolNames: () => [],
      getExperimentalTools: () => [],
    })();

    const expected = assembleDynamicPromptBlocks({
      model: "m",
      skillsModule: skills,
      sessionModule: session,
      indexerModule: indexer,
      registry,
      activeTags: [],
      capabilitiesBlock: (() => {
        const caps = pluginCapabilitiesBlock({ pluginManager: pm, pluginsVisible: true });
        return caps ? { source: "plugins", ...caps } : null;
      })(),
    });

    expect(runnerBlocks.map((b) => b.source)).toEqual(expected.map((b) => b.source));
  });
});
