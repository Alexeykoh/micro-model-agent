// 7RT8E5 волна A: остановка сессии гасит её субагентов, но не сиблингов
// при остановке одного прогона; executeByName не затирает ctx.abortSignal.
import { describe, it, expect } from "vitest";
import {
  registerSubagentRun,
  setSubagentRunStop,
  stopAllSubagentRuns,
  listSubagentRuns,
  resetSubagentRegistry,
} from "../../src/tools/subagent-registry";

function add(runId: string, sessionId: string, stop: () => void): void {
  registerSubagentRun({
    runId,
    parentSessionId: sessionId,
    task: runId,
    startedAt: Date.now(),
  });
  setSubagentRunStop(runId, stop);
}

describe("stopAllSubagentRuns", () => {
  it("останавливает только прогоны заданной сессии", () => {
    resetSubagentRegistry();
    const stopped: string[] = [];
    add("a", "s1", () => stopped.push("a"));
    add("b", "s1", () => stopped.push("b"));
    add("c", "s2", () => stopped.push("c"));

    expect(stopAllSubagentRuns("s1")).toBe(2);
    expect(stopped).toEqual(["a", "b"]);
    expect(listSubagentRuns("s2").map((r) => r.runId)).toEqual(["c"]);
  });

  it("идемпотентен: ручка очищается до вызова, повтор не дёргает stop", () => {
    resetSubagentRegistry();
    let calls = 0;
    add("a", "s1", () => {
      calls++;
      // Симулируем рекурсию: stop внутри вызывает stopAllSubagentRuns снова.
      stopAllSubagentRuns("s1");
    });

    expect(stopAllSubagentRuns("s1")).toBe(1);
    expect(calls).toBe(1);
    expect(stopAllSubagentRuns("s1")).toBe(0);
  });

  it("без sessionId останавливает все прогоны", () => {
    resetSubagentRegistry();
    const stopped: string[] = [];
    add("a", "s1", () => stopped.push("a"));
    add("b", "s2", () => stopped.push("b"));
    expect(stopAllSubagentRuns()).toBe(2);
    expect(stopped).toEqual(["a", "b"]);
  });
});

describe("shutdownAgent: каскад только у корневого агента", () => {
  it("вызывает stopSubagents, когда хост его передал", async () => {
    const { shutdownAgent } = await import("../../src/core/agent/surface");
    let called = 0;
    const host = {
      requestShutdown: () => {},
      stopSubagents: () => {
        called++;
        return 1;
      },
      pluginManager: { runOnSessionEnd: () => {} },
      logger: { info: () => {} },
      contextManager: {},
      baseDir: "C:/tmp",
    } as never;
    shutdownAgent(host, "ses_no_processes_here");
    expect(called).toBe(1);
  });

  it("не падает без stopSubagents (дочерний агент)", async () => {
    const { shutdownAgent } = await import("../../src/core/agent/surface");
    const host = {
      requestShutdown: () => {},
      pluginManager: { runOnSessionEnd: () => {} },
      logger: { info: () => {} },
      contextManager: {},
      baseDir: "C:/tmp",
    } as never;
    expect(() => shutdownAgent(host, "ses_no_processes_here")).not.toThrow();
  });
});

describe("pipeline_run: шаг регистрируется и останавливается", () => {
  it("stop сессии доходит до шагового агента", async () => {
    resetSubagentRegistry();
    const { pipelineRunTool } = await import("../../src/tools/pipeline-run");
    const { listSubagentRuns, stopAllSubagentRuns } = await import(
      "../../src/tools/subagent-registry"
    );
    let shutdownArgs: unknown[] = [];
    const ctx = {
      config: { contextWindow: 64000, contextBudget: {}, session: {} },
      baseDir: process.cwd(),
      sessionId: "ses_pipeline",
      logger: { info: () => {}, debug: () => {}, warn: () => {}, error: () => {} },
      llmProvider: { chat: async () => {}, countTokens: () => 1 },
      toolExecutor: { getToolDefinitions: () => [], setRecursionDepth: () => {} },
      recursionDepth: 0,
      agentFactory: () => ({
        run: async () => ({ success: true, text: "ok" }),
        shutdown: (...args: unknown[]) => {
          shutdownArgs = args;
        },
      }),
    } as never;
    const yaml = `name: p\nsteps:\n  - id: s1\n    agent: default\n    prompt: Do it\n`;
    const result = await pipelineRunTool.handler(ctx, { name: "p", yaml });
    expect(result.success).toBe(true);
    const runs = listSubagentRuns("ses_pipeline");
    expect(runs).toHaveLength(1);
    expect(runs[0].status).toBe("done");
    expect(stopAllSubagentRuns("ses_pipeline")).toBe(0); // ручка уже очищена в finally
    expect(shutdownArgs).toEqual([]);
  });
});

describe("executeByName: signal по умолчанию из ctx", () => {
  it("передаёт ctx.abortSignal, когда явный signal не задан", async () => {
    const { ToolExecutor } = await import("../../src/tools/executor");
    const { ToolRegistry } = await import("../../src/tools/registry");
    let seen: AbortSignal | undefined;
    const registry = new ToolRegistry();
    registry.register({
      name: "spy",
      description: "captures signal",
      parameters: { type: "object", properties: {} },
      security: { caps: [] },
      handler: async (ctx) => {
        seen = ctx.abortSignal;
        return { success: true, output: "ok" };
      },
    } as never);
    const controller = new AbortController();
    const ctx = {
      abortSignal: controller.signal,
      recursionDepth: 0,
      logger: { logToolCall: () => {}, logToolOutput: () => {}, debug: () => {}, warn: () => {} },
    } as never;
    const executor = new ToolExecutor(registry, ctx, { getAllPlugins: () => [] } as never);
    await executor.executeByName("spy", {});
    expect(seen).toBe(controller.signal);
  });
});
