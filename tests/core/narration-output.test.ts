/**
 * UI-ярлык narration: промежуточный текст перед tool batch получает
 * `kind: "narration"`, финальный ответ — без ярлыка; `live` — opt-out.
 */
import { describe, expect, it, vi } from "vitest";
import { Agent, type AgentDeps } from "../../src/core/agent";
import { DEFAULTS } from "../../src/config/defaults";

type ChunkKind = "answer" | "narration";

function createDeps(draftMode: "after-review" | "live"): AgentDeps {
  let call = 0;
  const replies = [
    async function* () {
      yield { type: "text" as const, content: "Проверю файл." };
      yield {
        type: "tool_call" as const,
        toolCall: {
          id: "t1",
          name: "write_file",
          arguments: JSON.stringify({ path: "src/a.ts", content: "x" }),
        },
      };
      yield { type: "done" as const, finishReason: "tool_calls" as const };
    },
    async function* () {
      yield { type: "text" as const, content: "Готово." };
      yield { type: "done" as const, finishReason: "stop" as const };
    },
  ];
  const chat = vi.fn(() => {
    const reply = replies[Math.min(call, replies.length - 1)];
    call++;
    return reply();
  });
  const messages: Array<{ role: string; content: string }> = [];
  const config = structuredClone(DEFAULTS);
  config.model = "test-model";
  config.autoPlan = false;
  config.critic.enabled = false;
  config.ui.draftMode = draftMode;

  const deps = {
    config,
    llmProvider: {
      model: "test-model",
      contextWindow: 4096,
      chat,
      countTokens: vi.fn().mockReturnValue(10),
      listModels: async () => [],
    },
    toolExecutor: {
      execute: vi.fn().mockResolvedValue({ success: true, output: "tool ok" }),
      getToolDefinitions: vi.fn().mockReturnValue([]),
      getRegistry: vi.fn().mockReturnValue({ get: vi.fn().mockReturnValue(undefined) }),
      updateProvider: vi.fn(),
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
      runOnText: vi.fn().mockImplementation((_c: unknown, chunk: string) => chunk),
      runOnMeta: vi.fn().mockImplementation((_c: unknown, chunk: string) => chunk),
      runOnError: vi.fn(),
      runOnSessionStart: vi.fn(),
      runOnSessionEnd: vi.fn(),
      runOnTurnEnd: vi.fn(),
      setHostBridge: vi.fn(),
    },
    contextManager: {
      addMessage: vi.fn((m: { role: string; content: string }) => messages.push(m)),
      getActiveHistory: vi.fn(() => messages),
      beginTurn: vi.fn(() => 0),
      getMessageCount: vi.fn(() => messages.length),
      needsCompaction: vi.fn().mockReturnValue(false),
      compact: vi.fn(),
      getEstimatedTokens: vi.fn().mockReturnValue(50),
      getBudget: vi.fn().mockReturnValue({ systemPrompt: 1024, responseReserve: 512, history: 2560 }),
      updateSystemPrompt: vi.fn(),
      getCompactionCount: vi.fn().mockReturnValue(0),
      getIterationsSinceCompaction: vi.fn().mockReturnValue(0),
      getQuality: vi.fn().mockReturnValue(100),
      noteIteration: vi.fn(),
      setToolTokens: vi.fn(),
      resetUserTurn: vi.fn(),
      clear: vi.fn(),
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
      initSessionLog: vi.fn(),
      closeSessionLog: vi.fn(),
      setSessionDir: vi.fn(),
    },
    baseDir: "/tmp",
    narrationGate: false,
    promptBlocks: [],
  };
  return deps as AgentDeps;
}

describe("narration chunk kind", () => {
  it("labels text flushed before a tool batch as narration and final answer without label", async () => {
    const events: Array<{ chunk: string; kind: ChunkKind | undefined }> = [];
    const agent = new Agent(createDeps("after-review"));
    const result = await agent.run("сделай", (chunk, kind) => events.push({ chunk, kind }));

    expect(result.success).toBe(true);
    expect(events).toContainEqual({ chunk: "Проверю файл.", kind: "narration" });
    expect(events).toContainEqual({ chunk: "Готово.", kind: undefined });
  });

  it("keeps live mode unlabelled (explicit opt-out)", async () => {
    const events: Array<{ chunk: string; kind: ChunkKind | undefined }> = [];
    const agent = new Agent(createDeps("live"));
    const result = await agent.run("сделай", (chunk, kind) => events.push({ chunk, kind }));

    expect(result.success).toBe(true);
    expect(events.some((e) => e.kind === "narration")).toBe(false);
    const text = events.map((e) => e.chunk).join("");
    expect(text).toContain("Проверю файл.");
    expect(text).toContain("Готово.");
  });
});
