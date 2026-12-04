import { describe, it, expect } from "vitest";
import { PluginManager } from "../../src/modules/plugins/manager";
import { runAfterToolPlugins } from "../../src/tools/executor-hooks";
import type { ToolContext } from "../../src/tools/types";
import type { UiNode, WebUiBridge, WebUiBridgeBinder } from "../../src/modules/types";

const node: UiNode = { kind: "text", text: "hello" };

function fakeBridge(): WebUiBridge {
  return {
    available: () => true,
    emit: () => "ub_1",
    update: () => true,
    remove: () => true,
  };
}

describe("ctx.webUi bridge", () => {
  it("injects a per-plugin bridge bound to the hook session", () => {
    const calls: Array<[string, string | undefined]> = [];
    const bridge = fakeBridge();
    const binder: WebUiBridgeBinder = {
      bind(plugin, sessionId) {
        calls.push([plugin, sessionId]);
        return bridge;
      },
    };
    const mgr = new PluginManager();
    let seen: unknown;
    mgr.register({
      name: "weather",
      onSessionStart(ctx) {
        seen = ctx.webUi;
      },
    });
    mgr.setWebUiBridge(binder);
    mgr.runOnSessionStart({ sessionManager: { id: "S1" } });
    expect(calls).toEqual([["weather", "S1"]]);
    expect(seen).toBe(bridge);
    expect((seen as WebUiBridge).emit(node)).toBe("ub_1");
  });

  it("leaves ctx.webUi absent without a bridge", () => {
    const mgr = new PluginManager();
    let keys: string[] = [];
    mgr.register({
      name: "spy",
      onSessionStart(ctx) {
        keys = Object.keys(ctx);
      },
    });
    mgr.runOnSessionStart({ logger: console });
    expect(keys).not.toContain("webUi");
  });

  it("does not overwrite a caller-provided webUi", () => {
    const mine = fakeBridge();
    const mgr = new PluginManager();
    let seen: unknown;
    mgr.register({
      name: "spy",
      onSessionStart(ctx) {
        seen = ctx.webUi;
      },
    });
    mgr.setWebUiBridge({ bind: () => fakeBridge() });
    mgr.runOnSessionStart({ webUi: mine });
    expect(seen).toBe(mine);
  });

  it("routes onWebAction only to the owning plugin", async () => {
    const mgr = new PluginManager();
    const seen: string[] = [];
    mgr.register({
      name: "owner",
      onWebAction(_ctx, req) {
        seen.push(req.actionId);
      },
    });
    mgr.register({ name: "other" });
    const ctx = {};
    const req = { sessionId: "S", blockId: "ub_1", actionId: "go" };
    await expect(mgr.runOnWebAction(ctx, "owner", req)).resolves.toBe("ok");
    await expect(mgr.runOnWebAction(ctx, "other", req)).resolves.toBe("no_handler");
    await expect(mgr.runOnWebAction(ctx, "missing", req)).resolves.toBe("no_plugin");
    expect(seen).toEqual(["go"]);
  });

  it("injects webUi into ToolExecutor's direct onAfterTool path", async () => {
    const bridge = fakeBridge();
    const mgr = new PluginManager();
    mgr.setWebUiBridge({ bind: () => bridge });
    let seen: unknown;
    const plugin = {
      name: "weather",
      onAfterTool(ctx: Record<string, unknown>) {
        seen = ctx.webUi;
      },
    };
    const ctx = { sessionId: "S1", logger: console } as unknown as ToolContext;
    await runAfterToolPlugins(
      ctx,
      { id: "t1", name: "bash", arguments: {} },
      { success: true, output: "ok" },
      undefined,
      [plugin],
    );
    expect(seen).toBe(bridge);
    mgr.setWebUiBridge(null);
  });

  it("inherits the UI bridge in runner clones sharing the gate", () => {
    const main = new PluginManager();
    const runner = new PluginManager();
    runner.shareGateWith(main);
    const bridge = fakeBridge();
    let seen: unknown;
    main.setWebUiBridge({ bind: () => bridge });
    main.register({
      name: "spy",
      onSessionStart(ctx) {
        seen = ctx.webUi;
      },
    });
    runner.register({
      name: "spy",
      onSessionStart(ctx) {
        seen = ctx.webUi;
      },
    });
    runner.runOnSessionStart({ sessionManager: { id: "S" } });
    expect(seen).toBe(bridge);
  });
});
