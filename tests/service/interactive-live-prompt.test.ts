/**
 * INV-SI-1/2: живой сервисный путь interactive → реальный Agent → system.
 *
 * Задача проходит через `startAgentService` и `runTask`, но вместо внешней
 * модели — scripted-провайдер. Он фиксирует system-сообщение первого запроса:
 * это доказывает, что `applyTaskScope` доехал до реальной сборки промпта, а не
 * только до флага на заглушке. Question-flow отдельно держит
 * `tests/service/interactive.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Agent, type AgentDeps } from "../../src/core/agent";
import type { SessionRunner } from "../../src/core/bootstrap/session-runner";
import { DEFAULTS } from "../../src/config/defaults";
import { estimateTokens } from "../../src/llm/token-counter";
import { startAgentService } from "../../src/modules/service/module";
import type { SessionManager } from "../../src/modules/session";
import { ToolRegistry } from "../../src/tools/registry";
import { httpJson } from "./http-client";
import { cleanupServiceDir, firstSessionId, makeServiceDeps, tempServiceDir } from "./harness";

const INTERACTIVE_PROMPT_MAX_TOKENS = 300;

let dir: string;
let stop: (() => void) | undefined;

beforeEach(() => {
  dir = tempServiceDir();
});
afterEach(() => {
  stop?.();
  stop = undefined;
  cleanupServiceDir(dir);
});

/** Реальные депы агента с scripted-провайдером; харнесс-блоки — чтобы утечка была видна. */
function scriptedAgent(captured: { system?: string }) {
  const provider = {
    model: "test-model",
    contextWindow: 4096,
    countTokens: vi.fn((text: string) => estimateTokens(text)),
    chat: vi.fn(async function* (messages: Array<{ role: string; content: string }>) {
      captured.system ??= messages.find((m) => m.role === "system")?.content;
      yield { type: "text" as const, content: "ok" };
      yield { type: "done" as const, finishReason: "stop" as const };
    }),
  };
  const history: Array<{ role: string; content: string }> = [];
  const deps = {
    config: {
      ...structuredClone(DEFAULTS),
      maxToolIterations: 3,
      autoPlan: false,
      critic: { ...DEFAULTS.critic, enabled: false },
    },
    llmProvider: provider,
    toolExecutor: {
      execute: vi.fn().mockResolvedValue({ success: true, output: "ok" }),
      getToolDefinitions: vi.fn().mockReturnValue([]),
      getRegistry: vi.fn().mockReturnValue({ get: vi.fn().mockReturnValue(undefined) }),
      updateProvider: vi.fn(),
      getToolTags: vi.fn().mockReturnValue([]),
      setPromptIO: vi.fn(),
    },
    pluginManager: {
      getAllPlugins: vi.fn().mockReturnValue([]),
      runOnBuildPrompt: vi.fn().mockReturnValue([]),
      runOnBeforeThink: vi.fn(),
      runOnBeforeTool: vi.fn().mockResolvedValue(true),
      runOnAfterTool: vi.fn(),
      runOnAfterThink: vi.fn(),
      runOnToolCall: vi.fn(),
      runOnPhase: vi.fn(),
      runOnToolStart: vi.fn(),
      runOnToolEnd: vi.fn(),
      runOnText: vi.fn().mockImplementation((_ctx: unknown, chunk: string) => chunk),
      runOnMeta: vi.fn().mockImplementation((_ctx: unknown, chunk: string) => chunk),
      runOnError: vi.fn(),
      runOnSessionStart: vi.fn(),
      runOnSessionEnd: vi.fn(),
      runOnTurnEnd: vi.fn(),
      setHostBridge: vi.fn(),
    },
    contextManager: {
      addMessage: vi.fn((m: { role: string; content: string }) => history.push(m)),
      setHarnessSink: vi.fn(),
      getMessageCount: vi.fn(() => history.length),
      needsCompaction: vi.fn().mockReturnValue(false),
      compact: vi.fn(),
      getActiveHistory: vi.fn(() => history),
      clear: vi.fn(() => {
        history.length = 0;
      }),
      getEstimatedTokens: vi.fn(() => history.reduce((sum, m) => sum + estimateTokens(String(m.content)), 0)),
      getBudget: vi.fn().mockReturnValue({ systemPrompt: 1024, responseReserve: 512, history: 2560 }),
      updateSystemPrompt: vi.fn((prompt: string) => {
        const index = history.findIndex((m) => m.role === "system");
        if (index >= 0) history[index] = { role: "system", content: prompt };
        else history.unshift({ role: "system", content: prompt });
      }),
      getCompactionCount: vi.fn().mockReturnValue(0),
      getIterationsSinceCompaction: vi.fn().mockReturnValue(0),
      getQuality: vi.fn().mockReturnValue(100),
      noteIteration: vi.fn(),
      setToolTokens: vi.fn(),
      resize: vi.fn(),
      setStandingDirective: vi.fn(),
      clearStandingDirective: vi.fn(),
      resetUserTurn: vi.fn(),
      addPendingImage: vi.fn(),
      getPendingImages: vi.fn().mockReturnValue([]),
      standingDirectives: { clear: vi.fn() },
    },
    hallucinationDetector: {
      validate: vi.fn().mockReturnValue({ status: "pass" as const }),
      getConfidenceCheck: vi.fn().mockReturnValue({ setPreviousResponse: vi.fn() }),
      getConsistencyCheck: vi.fn().mockReturnValue({
        trackDecision: vi.fn(),
        trackCreatedFile: vi.fn(),
        trackDeletedFile: vi.fn(),
      }),
    },
    logger: {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      diagnostic: vi.fn(),
      logLLMRequest: vi.fn(),
      logLLMResponse: vi.fn(),
      logToolCall: vi.fn(),
      logToolOutput: vi.fn(),
      logDirective: vi.fn(),
      initSessionLog: vi.fn(),
      closeSessionLog: vi.fn(),
      setSessionDir: vi.fn(),
      forSession: vi.fn(),
    },
    baseDir: dir,
    toolTags: [],
    promptBlocks: [
      {
        source: "agents-md",
        label: "instructions",
        content: "HARNESS AGENTS.md MUST NOT LEAK",
        priority: "high",
        essential: true,
        estimatedTokens: 8,
        kind: "instructions",
      },
    ],
    noAgentsMd: true,
  } as unknown as AgentDeps;
  return new Agent(deps);
}

/** Раннер с настоящим агентом; остальное — минимальный контракт runTask. */
function runnerFor(agent: Agent, sessionId: string, sessionManager: SessionManager): SessionRunner {
  return {
    sessionId,
    agent,
    sessionManager: sessionManager.forkPinned(sessionId),
    execModule: { getActivePlan: () => null },
    registry: new ToolRegistry(),
    toolCtx: { exitOnComplete: false, toolAllowlist: undefined },
    contextManager: { addPendingImage: () => {}, getActiveHistory: () => [] },
    dispose() {},
  } as unknown as SessionRunner;
}

describe("interactive service prompt (live path)", () => {
  it("sends the service-interactive system prompt and restores the profile", async () => {
    const captured: { system?: string } = {};
    const agent = scriptedAgent(captured);
    const deps = makeServiceDeps({ dir });
    const sessionManager = deps.sessionManager;
    let runner: SessionRunner | undefined;
    deps.spawnRunner = (id) => {
      runner = runnerFor(agent, id, sessionManager);
      return runner;
    };
    const svc = startAgentService(deps);
    stop = svc.stop;
    const url = await svc.url;
    const sid = await firstSessionId(url);

    const submitted = await httpJson(`${url}/v1/sessions/${sid}/tasks`, {
      method: "POST",
      json: { input: "answer briefly", mode: "interactive" },
    });
    expect(submitted.status).toBe(202);
    const jobId = submitted.json.jobId as string;

    let done: Record<string, unknown> | null = null;
    for (let i = 0; i < 200 && !done; i++) {
      const body = await httpJson(`${url}/v1/tasks/${jobId}`);
      if (body.json.status === "succeeded" || body.json.status === "failed") done = body.json;
      else await new Promise((r) => setTimeout(r, 10));
    }
    expect(done?.status).toBe("succeeded");
    expect(captured.system).toBeDefined();
    const system = captured.system ?? "";
    expect(system).toContain("interactive service request");
    expect(system).not.toContain("HARNESS AGENTS.md MUST NOT LEAK");
    expect(estimateTokens(system)).toBeLessThan(INTERACTIVE_PROMPT_MAX_TOKENS);
    expect(runner?.agent.promptProfile).toBe("full");
  });
});
