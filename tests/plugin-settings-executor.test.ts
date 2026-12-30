// Регрессия: плагинные хуки и handler'ы тулов, исполняемые ToolExecutor,
// должны видеть ctx.settings (и живые геттеры ToolContext), иначе внешний
// плагин с заполненным settings.json всегда отвечает «не заданы ключи».
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginManager } from "../src/modules/plugins/manager";
import { ToolExecutor } from "../src/tools/executor";
import { ToolRegistry } from "../src/tools/registry";
import type { AgentPlugin, PluginHookContext } from "../src/modules/types";
import type { ToolContext, ToolDefinition } from "../src/tools/types";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function tmpPluginDir(values: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-plugin-settings-live-"));
  dirs.push(dir);
  writeFileSync(join(dir, "plugin.ts"), "export default {};\n");
  writeFileSync(join(dir, "settings.json"), JSON.stringify(values));
  return dir;
}

function makeCtx(logger: ReturnType<typeof makeLogger>): ToolContext {
  const base = {
    baseDir: tmpdir(),
    logger,
    exitOnComplete: false,
  } as unknown as ToolContext;
  let config: unknown = { model: "m" };
  Object.defineProperty(base, "config", {
    get: () => config,
    enumerable: false,
    configurable: true,
  });
  Object.defineProperty(base, "setTestConfig", {
    value: (next: unknown) => {
      config = next;
    },
    enumerable: false,
  });
  return base;
}

function makeLogger() {
  return {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
    debug: vi.fn(),
    logToolCall: vi.fn(),
    logToolOutput: vi.fn(),
  };
}

const SCHEMA = [
  { key: "icloudAppleId", type: "string" as const },
  { key: "icloudAppPassword", type: "string" as const, secret: true },
];

describe("PluginManager ctx для ToolExecutor (settings + дескрипторы)", () => {
  it("onBeforeTool и onAfterTool видят settings из файла плагина", async () => {
    const dir = tmpPluginDir({ icloudAppleId: "a@icloud.com", icloudAppPassword: "pw" });
    const seen: Record<string, unknown>[] = [];
    const manager = new PluginManager();
    const plugin: AgentPlugin = {
      name: "cloud-suite",
      path: join(dir, "plugin.ts"),
      settingsSchema: SCHEMA,
      onBeforeTool: (ctx) => {
        seen.push((ctx.settings as { get(n: string): Record<string, unknown> }).get("cloud-suite"));
        return true;
      },
      onAfterTool: (ctx) => {
        seen.push((ctx.settings as { get(n: string): Record<string, unknown> }).get("cloud-suite"));
      },
    };
    manager.register(plugin);

    const registry = new ToolRegistry();
    registry.register(
      {
        name: "noop",
        description: "noop",
        parameters: { type: "object", properties: {} },
        security: { caps: [] },
        handler: async () => ({ success: true, output: "ok" }),
      },
      "core",
    );
    const logger = makeLogger();
    const executor = new ToolExecutor(registry, makeCtx(logger), manager);
    const result = await executor.execute({ id: "c1", name: "noop", arguments: {} });

    expect(result.success).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[0]).toMatchObject({ icloudAppleId: "a@icloud.com" });
  });

  it("handler тула плагина видит settings и не теряет живой getter config", async () => {
    const dir = tmpPluginDir({ icloudAppleId: "a@icloud.com", icloudAppPassword: "pw" });
    let seenConfig: unknown;
    const def: ToolDefinition = {
      name: "whoami",
      description: "read settings",
      parameters: { type: "object", properties: {} },
      security: { caps: [] },
      handler: async (ctx) => {
        seenConfig = (ctx as unknown as { config: unknown }).config;
        const access = ctx.settings as { get(n: string): Record<string, unknown> } | undefined;
        return { success: true, output: JSON.stringify(access?.get("cloud-suite") ?? null) };
      },
    };
    const manager = new PluginManager();
    manager.register({
      name: "cloud-suite",
      path: join(dir, "plugin.ts"),
      settingsSchema: SCHEMA,
      getToolDefinitions: () => [def],
    });
    const registry = new ToolRegistry();
    manager.attachToolRegistry(registry);

    const logger = makeLogger();
    const ctx = makeCtx(logger);
    const executor = new ToolExecutor(registry, ctx, manager);
    const result = await executor.execute({
      id: "c2",
      name: "plugin__cloud-suite__whoami",
      arguments: {},
    });

    expect(result.success).toBe(true);
    expect(JSON.parse(result.output)).toMatchObject({ icloudAppleId: "a@icloud.com" });
    expect(seenConfig).toEqual({ model: "m" });
  });

  it("хук видит живой config-геттер, а не снимок спреда", async () => {
    const manager = new PluginManager();
    let hookConfig: unknown;
    let hookSession: unknown;
    manager.register({
      name: "observer",
      onBeforeTool: (ctx: PluginHookContext) => {
        hookConfig = (ctx as unknown as { config: unknown }).config;
        hookSession = ctx.sessionId;
        return true;
      },
    });
    const registry = new ToolRegistry();
    registry.register(
      {
        name: "noop",
        description: "noop",
        parameters: { type: "object", properties: {} },
        security: { caps: [] },
        handler: async () => ({ success: true, output: "ok" }),
      },
      "core",
    );
    const ctx = makeCtx(makeLogger());
    Object.defineProperty(ctx, "sessionId", { get: () => "ses_live", enumerable: false });
    const executor = new ToolExecutor(registry, ctx, manager);
    await executor.execute({ id: "c3", name: "noop", arguments: {} });

    expect(hookConfig).toEqual({ model: "m" });
    expect(hookSession).toBe("ses_live");
  });
});
