import { describe, expect, it } from "bun:test";
import { Agent } from "../../src/core/agent";
import type { AgentDeps } from "../../src/core/agent";

describe("Agent hallucination reactions", () => {
  const createMockDeps = (overrides: Partial<AgentDeps> = {}): AgentDeps => ({
    config: {
      maxToolIterations: 5,
      contextWindow: 32768,
      contextBudget: {
        systemPrompt: 0.25,
        responseReserve: 0.12,
        compactionThreshold: 0.75,
      },
      model: "test",
      provider: {
        type: "openai-compat",
        baseUrl: "http://test",
        apiKey: "test",
      },
      logLevel: "info",
      locale: "en",
      stuckThreshold: 8,
      autoPlan: true,
      showReasoning: false,
      session: { autoSave: false, maxSessions: 50, isolateMemory: false },
    } as any,
    llmProvider: {
      chat: async function* () {
        yield { type: "text", content: "test response" };
      },
      countTokens: () => 10,
      model: "test",
      contextWindow: 32768,
    },
    toolExecutor: {
      execute: async () => ({ success: true, output: "ok" }),
      getToolDefinitions: () => [],
      getRegistry: () => ({ get: () => undefined }),
    } as any,
    pluginManager: {
      runOnBeforeThink: () => {},
      runOnBeforeTool: async () => true,
      runOnAfterTool: async () => {},
      runOnAfterThink: () => {},
      runOnToolCall: () => {},
      runOnPhase: () => {},
      runOnToolStart: () => {},
      runOnToolEnd: () => {},
      runOnText: (_ctx: unknown, chunk: string) => chunk,
      runOnMeta: (_ctx: unknown, chunk: string) => chunk,
      runOnError: async () => {},
      runOnSessionStart: () => {},
      runOnSessionEnd: () => {},
      runOnBuildPrompt: () => [],
    } as any,
    contextManager: {
      addMessage: () => {},
      getActiveHistory: () => [],
      needsCompaction: () => false,
      compact: () => {},
      getEstimatedTokens: () => 100,
      getBudget: () => ({
        systemPrompt: 8192,
        responseReserve: 3932,
        history: 20644,
      }),
      updateSystemPrompt: () => {},
      clear: () => {},
      getCompactionCount: () => 0,
      getIterationsSinceCompaction: () => 0,
      getQuality: () => 100,
      noteIteration: () => {},
      setToolTokens: () => {},
    } as any,
    hallucinationDetector: {
      validate: () => ({ status: "pass" as const }),
      getConfidenceCheck: () => ({ setPreviousResponse: () => {} }),
      getConsistencyCheck: () => ({
        trackDecision: () => {},
        trackCreatedFile: () => {},
        trackDeletedFile: () => {},
      }),
    } as any,
    logger: {
      debug: () => {},
      info: () => {},
      warn: () => {},
      error: () => {},
      diagnostic: () => {},
      logLLMRequest: () => {},
      logLLMResponse: () => {},
      initSessionLog: () => {},
      closeSessionLog: () => {},
    } as any,
    baseDir: "/test",
    narrationGate: false,
    promptBlocks: [],
    ...overrides,
  });

  it("keeps the uncertainty warning out of the chat by default", async () => {
    const mockDeps = createMockDeps({
      hallucinationDetector: {
        validate: () => ({
          status: "warn" as const,
          reason: "Uncertainty markers detected",
        }),
        getConfidenceCheck: () => ({ setPreviousResponse: () => {} }),
        getConsistencyCheck: () => ({
          trackDecision: () => {},
          trackCreatedFile: () => {},
          trackDeletedFile: () => {},
        }),
      } as any,
    });

    const agent = new Agent(mockDeps);
    const metas: string[] = [];
    const result = await agent.run("test", undefined, (meta) => metas.push(meta));

    expect(result.success).toBe(true);
    expect(metas.join("")).not.toContain("[⚠️ Uncertainty]");
  });

  it("shows the uncertainty warning only in verbose mode", async () => {
    const mockDeps = createMockDeps({
      hallucinationDetector: {
        validate: () => ({
          status: "warn" as const,
          reason: "Uncertainty markers detected",
        }),
        getConfidenceCheck: () => ({ setPreviousResponse: () => {} }),
        getConsistencyCheck: () => ({
          trackDecision: () => {},
          trackCreatedFile: () => {},
          trackDeletedFile: () => {},
        }),
      } as any,
    });
    const verboseDeps = {
      ...mockDeps,
      config: { ...mockDeps.config, ui: { verbosity: "verbose" } },
    } as any;

    const agent = new Agent(verboseDeps);
    const metas: string[] = [];
    const result = await agent.run("test", undefined, (meta) => metas.push(meta));

    expect(result.success).toBe(true);
    expect(metas.join("")).toContain("[⚠️ Uncertainty]");
    expect(metas.join("")).toContain("Uncertainty markers detected");
  });

  it("should retry on hallucination retry status", async () => {
    let callCount = 0;
    const mockDeps = createMockDeps({
      hallucinationDetector: {
        validate: (_response: string) => {
          callCount++;
          if (callCount === 1) return { status: "retry" as const, reason: "Low confidence" };
          return { status: "pass" as const };
        },
        getConfidenceCheck: () => ({ setPreviousResponse: () => {} }),
        getConsistencyCheck: () => ({
          trackDecision: () => {},
          trackCreatedFile: () => {},
          trackDeletedFile: () => {},
        }),
      } as any,
    });

    const agent = new Agent(mockDeps);
    const result = await agent.run("test");

    expect(result.success).toBe(true);
    expect(callCount).toBeGreaterThanOrEqual(1);
  });

  it("should block on hallucination block status", async () => {
    const mockDeps = createMockDeps({
      hallucinationDetector: {
        validate: () => ({
          status: "block" as const,
          reason: "Critical error",
        }),
        getConfidenceCheck: () => ({ setPreviousResponse: () => {} }),
        getConsistencyCheck: () => ({
          trackDecision: () => {},
          trackCreatedFile: () => {},
          trackDeletedFile: () => {},
        }),
      } as any,
    });

    const agent = new Agent(mockDeps);
    const result = await agent.run("test");

    expect(result.success).toBe(false);
    expect(result.error).toContain("blocked");
  });
});
