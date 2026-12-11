import { describe, expect, it } from "vitest";
import { buildRunnerDynamicBlocks } from "../../../src/core/bootstrap/session-runner-scope";
import { pluginCapabilitiesBlock } from "../../../src/modules/plugins/capabilities-block";
import { ToolRegistry } from "../../../src/tools/registry";
import type { PluginManager } from "../../../src/modules/plugins/manager";
import type { PluginRecord } from "../../../src/modules/plugins/records";

function pluginRecord(name: string, tools: string[]): PluginRecord {
  return {
    name,
    builtin: false,
    system: false,
    draft: true,
    enabled: true,
    hasSettings: false,
    provides: { tools, hooks: [] },
    permissions: [],
    warnings: [],
  };
}

const manager = {
  getRecords: () => [pluginRecord("weather", ["plugin__weather__weather"])],
} as unknown as PluginManager;

describe("plugin capabilities", () => {
  it("не рекомендует тул плагина, которого нет в callable-схеме", () => {
    const block = pluginCapabilitiesBlock({
      pluginManager: manager,
      pluginsVisible: true,
      callableTools: new Set(["read_file"]),
    });
    expect(block?.content ?? "").not.toContain("plugin__weather__weather");
  });

  it("оставляет capability, когда тул плагина попал в схему", () => {
    const block = pluginCapabilitiesBlock({
      pluginManager: manager,
      pluginsVisible: true,
      callableTools: new Set(["plugin__weather__weather"]),
    });
    expect(block?.content).toContain("plugin__weather__weather");
  });

  it("раннер не рекламирует locked capability в собранном промпте", () => {
    const none = { getSystemPromptBlock: () => null };
    const blocks = buildRunnerDynamicBlocks({
      getModel: () => "m",
      skillsModule: none,
      sessionModule: none,
      indexerModule: none,
      registry: new ToolRegistry(),
      runnerTags: [],
      pluginManager: manager,
      getVisibleToolNames: () => new Set<string>(),
      getExperimentalTools: () => [],
    })();
    const caps = blocks.find((b) => b.source === "plugins");
    expect(caps?.content ?? "").not.toContain("plugin__weather__weather");
  });
});
