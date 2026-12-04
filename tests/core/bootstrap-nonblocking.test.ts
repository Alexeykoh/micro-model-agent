import { describe, expect, it } from "vitest";
import { DeferredBoot } from "../../src/core/bootstrap/deferred-boot";
import { applyLateCapabilities, type LateCapabilitiesAgent } from "../../src/core/bootstrap/late-capabilities-apply";
import { scheduleStartupReasoningProbe } from "../../src/core/bootstrap/provider-reasoning-probe";
import { publishReasoningCaps, type CapsDeps } from "../../src/core/agent/reasoning-reprobe";
import { getRememberedReasoningMechanism } from "../../src/modules/reasoning/probe";
import { DEFAULTS } from "../../src/config/defaults";
import type { AppConfig } from "../../src/config/types";
import type { LLMProvider } from "../../src/llm/provider";
import type { ProviderProbesBox } from "../../src/core/agent/deps";
import type { DiscoveredCapabilities } from "../../src/core/agent/provider-probes";
import {
  refreshMcpPromptBlock,
  subscribeMcpDiscovery,
} from "../../src/core/bootstrap/mcp-discovery-sync";
import { buildMcpPromptBlock } from "../../src/modules/mcp/tool-shape";
import { MCPModule } from "../../src/modules/mcp/module";
import { scheduleStartupOverflow } from "../../src/core/bootstrap/modules-prompt";
import { Logger } from "../../src/logger/app-logger";
import { ToolRegistry, type RegisteredTool } from "../../src/tools/registry";
import { registerOwnedTools } from "../../src/core/module-host";
import type { PromptBlock } from "../../src/core/types";

// Fake MCP server: answers initialize + tools/list over JSON-RPC/NDJSON.
const ECHO_SERVER = `
  let buf = "";
  process.stdin.on("data", (d) => {
    buf += d.toString();
    let i;
    while ((i = buf.indexOf("\\n")) !== -1) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.method === "initialize") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { capabilities: {} } }) + "\\n");
      } else if (msg.method === "tools/list") {
        process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "echo", description: "Echo tool" }] } }) + "\\n");
      }
    }
  });
`;
const echoConfig = {
  mcpServers: {
    fake: { enabled: true, name: "fake", command: process.execPath, args: ["-e", ECHO_SERVER] },
  },
};

/** Ловит warn без подмены типа логгера (в тестах ядра casts под гейтом). */
class WarningLogger extends Logger {
  readonly warnings: string[] = [];
  override warn(message: string): void {
    this.warnings.push(message);
  }
}

/** Реестр, который падает на чтении — проверяет логирование отказа refresh. */
class ThrowingRegistry extends ToolRegistry {
  override getAll(): RegisteredTool[] {
    throw new Error("registry boom");
  }
}

/**
 * GC9TGK: первый ответ UI не должен ждать фоновых шагов старта.
 * Тест падал бы до правки: `MCPModule.initialize()` ожидал discovery (~5 с),
 * а `DeferredBoot` не существовал.
 */
describe("bootstrap heavy steps are deferred", () => {
  it("DeferredBoot returns immediately and records completion/failure", async () => {
    const boot = new DeferredBoot();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const started = Date.now();
    const promise = boot.run("slow", gate);
    const kickoffMs = Date.now() - started;

    expect(kickoffMs).toBeLessThan(50);
    expect(boot.pendingNames()).toEqual(["slow"]);
    expect(boot.snapshot()[0]?.settledAt).toBeUndefined();

    release?.();
    await promise;
    expect(boot.pendingNames()).toEqual([]);
    expect(boot.snapshot()[0]?.settledAt).toBeGreaterThanOrEqual(boot.snapshot()[0]!.startedAt);

    const failed = new DeferredBoot();
    await failed.run("broken", Promise.reject(new Error("boom")));
    expect(failed.snapshot()[0]?.error).toBe("boom");
  });

  it("DeferredBoot deduplicates run() with the same step name", async () => {
    const boot = new DeferredBoot();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Второй промис резолвится через 200 мс: если бы он был принят в учёт,
    // boot.all() ждал бы его — тест упал бы по времени, а не завис.
    const slowSecond = new Promise<void>((resolve) => setTimeout(resolve, 200));
    const first = boot.run("dup", gate);
    const second = boot.run("dup", slowSecond);

    expect(second).toBe(first);
    expect(boot.snapshot()).toHaveLength(1);
    release?.();
    const started = Date.now();
    await first;
    await boot.all();
    expect(Date.now() - started).toBeLessThan(100);
    expect(boot.pendingNames()).toEqual([]);
  });

  it("MCP initialize registers configs but does not wait for tool discovery", async () => {
    const logger = new Logger("error");
    // Сервер не отвечает на initialize: discovery упирается в config.timeout,
    // но initialize должен вернуться до его резолва.
    const cfg = {
      mcpServers: {
        slow: {
          enabled: true,
          name: "slow",
          command: process.execPath,
          args: ["-e", "setTimeout(() => {}, 2000)"],
          timeout: 150,
        },
      },
    };
    const mcp = new MCPModule(cfg as never, logger.child("mcp"));

    const started = Date.now();
    await mcp.initialize();
    const kickoffMs = Date.now() - started;

    expect(kickoffMs).toBeLessThan(100);
    const discovery = mcp.getDiscoveryPromise();
    expect(discovery).toBeDefined();
    expect(mcp.getToolDefinitions().some((tool) => tool.name.includes("connect"))).toBe(true);
    await discovery;
  });

  it("subscribeMcpDiscovery refreshes tools and the very same prompt block", async () => {
    const logger = new Logger("error");
    const boot = new DeferredBoot();
    const registry = new ToolRegistry();
    const mcp = new MCPModule(echoConfig as never, logger.child("mcp"));
    await mcp.initialize();
    registerOwnedTools(
      registry,
      mcp.getToolDefinitions().map((tool) => ({ tool, owner: "mcp" })),
    );
    const block: PromptBlock = { ...buildMcpPromptBlock(["fake"], [])!, source: "mcp" };
    const blocks = [block];
    expect(block.content).toContain("not yet connected");

    subscribeMcpDiscovery({
      mcp,
      toolRegistry: registry,
      promptBlocks: blocks,
      deferred: boot,
      logger,
    });
    await boot.all();

    expect(registry.list()).toContain("mcp__fake__echo");
    expect(registry.list()).not.toContain("mcp__fake__connect");
    expect(blocks[0]).toBe(block); // именно тот объект, что у агента в deps.promptBlocks
    expect(block.content).toContain("mcp__fake__echo");
    expect(block.content).not.toContain("not yet connected");
  });

  it("subscribeMcpDiscovery logs a failure instead of rejecting unhandled", async () => {
    const spyLogger = new WarningLogger("error");
    const boot = new DeferredBoot();
    const brokenRegistry = new ThrowingRegistry();
    const mcp = new MCPModule(echoConfig as never, spyLogger);
    await mcp.initialize();

    subscribeMcpDiscovery({
      mcp,
      toolRegistry: brokenRegistry,
      promptBlocks: [],
      deferred: boot,
      logger: spyLogger,
    });
    await boot.all();

    expect(spyLogger.warnings.some((message) => message.includes("registry boom"))).toBe(true);
  });

  it("applies late capabilities resolution to agent deps and the provider", async () => {
    const config: AppConfig = {
      ...DEFAULTS,
      model: "late-model",
      provider: {
        ...DEFAULTS.provider,
        active: "late",
        entries: [{ type: "openai-compat", label: "late", baseUrl: "http://late.local/v1" }],
      },
      reasoning: { ...DEFAULTS.reasoning, mode: "none" },
    };
    const llmProvider: LLMProvider = {
      model: config.model,
      contextWindow: config.contextWindow,
      async *chat() {},
      countTokens: () => 0,
      listModels: async () => [],
    };
    // Discovery приземлилась с резолвом, отличным от пресета openai-effort.
    const resolved: DiscoveredCapabilities = {
      reachable: true,
      capabilities: {
        reasoningStrategy: "prompt-tag",
        reasoningOff: true,
        reasoningLevels: ["high", "low"],
      },
    };
    const ref: ProviderProbesBox = { probe: resolved.capabilities, reachable: true };
    const capabilitiesPromise = Promise.resolve(resolved);
    const probe = scheduleStartupReasoningProbe({
      config,
      llmProvider,
      capabilitiesRef: ref,
      probeBaseUrl: "http://late.local/v1",
      logger: new Logger("error"),
      capabilitiesPromise,
    });
    await probe;

    // reconfigure публикует caps в deps и пересобирает провайдера (INV-R8).
    const deps: CapsDeps = {
      config,
      capabilitiesProbeRef: ref,
      reasoningStrategy: "openai-effort",
      reasoningLevels: undefined,
    };
    publishReasoningCaps(deps, config);
    expect(deps.reasoningStrategy).toBe("prompt-tag");
    expect(deps.reasoningLevels).toEqual(["high", "low"]);
    expect(getRememberedReasoningMechanism("http://late.local/v1", config.model)).toMatchObject({
      strategy: "prompt-tag",
      reasoningOff: true,
    });

    const calls: Array<{ probe?: boolean }> = [];
    const agent: LateCapabilitiesAgent = {
      currentIteration: 0,
      async reconfigure(_config, opts) {
        calls.push(opts ?? {});
      },
    };
    applyLateCapabilities({ agent, config, resolved: probe, logger: new Logger("error") });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toEqual([{ probe: false }]);

    const busy: LateCapabilitiesAgent = { currentIteration: 1, reconfigure: agent.reconfigure };
    applyLateCapabilities({ agent: busy, config, resolved: probe, logger: new Logger("error") });
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(calls).toHaveLength(1); // во время хода reconfigure не дёргаем
  });

  it("refreshes the already-collected MCP prompt block after discovery", async () => {
    const logger = new Logger("error");
    const mcp = new MCPModule(echoConfig as never, logger.child("mcp"));
    const block: PromptBlock = { ...buildMcpPromptBlock(["fake"], [])!, source: "mcp" };
    const blocks = [block];

    await mcp.initialize();
    await mcp.getDiscoveryPromise();
    refreshMcpPromptBlock(mcp, blocks);

    expect(block.content).toContain("mcp__fake__echo");
    expect(block.content).not.toContain("not yet connected");
    expect(block.estimatedTokens).toBeGreaterThan(0);
  });

  it("marks the MCP prompt block degraded when every server fails hard", async () => {
    const logger = new Logger("error");
    const mcp = new MCPModule(
      {
        mcpServers: {
          dead: {
            enabled: true,
            name: "dead",
            // Жёсткий отказ (exit), а не таймаут: таймаут оставляет сервер
            // доступным для lazy connect и не должен помечать блок degraded.
            command: process.execPath,
            args: ["-e", "process.exit(1)"],
            timeout: 5000,
          },
        },
      } as never,
      logger.child("mcp"),
    );
    const block: PromptBlock = { ...buildMcpPromptBlock(["dead"], [])!, source: "mcp" };

    await mcp.initialize();
    await mcp.getDiscoveryPromise();
    refreshMcpPromptBlock(mcp, [block]);

    expect(block.content).not.toContain("not yet connected");
    expect(block.degraded?.reason).toMatch(/discovery failed/);
  });
});

describe("startup overflow check waits for auto context probe", () => {
  it("does not warn before the probe resolves when contextAuto is on", async () => {
    let release!: () => void;
    const probe = new Promise<void>((resolve) => {
      release = resolve;
    });
    let runs = 0;

    scheduleStartupOverflow(
      { config: { contextAuto: true }, contextProbePromise: probe } as never,
      () => runs++,
    );
    expect(runs).toBe(0);

    release();
    await probe;
    await Promise.resolve();
    expect(runs).toBe(1);
  });

  it("checks immediately when there is no probe or contextAuto is off", () => {
    let runs = 0;
    scheduleStartupOverflow({ config: { contextAuto: true } } as never, () => runs++);
    scheduleStartupOverflow(
      { config: { contextAuto: false }, contextProbePromise: new Promise(() => {}) } as never,
      () => runs++,
    );
    expect(runs).toBe(2);
  });
});
