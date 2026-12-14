/**
 * Пре-исполнительный narration-gate (спека 2026-12-05-tool-narration-gate):
 * молчаливый tool-батч возвращается модели ДО исполнения, после бюджета
 * повторов исполняется как раньше. Тест держит главное: под бюджетом фаза LLM
 * возвращает `continue`, а не `ok` с tool_calls, и повтор не засчитывается.
 */
import { describe, expect, it } from "vitest";
import { runLlmPhase, type LlmPhaseHost } from "../../src/core/agent/loop-llm";
import { createLoopState, type LoopState } from "../../src/core/agent/loop-state";
import {
  MIN_NARRATION_CHARS,
  NARRATION_GATE_RETRIES,
} from "../../src/core/agent/constants";
import {
  hasTurnNarration,
  shouldGateNarration,
  type NarrationHistoryMessage,
} from "../../src/core/agent/narration-gate";
import { t } from "../../src/i18n/index";

interface Chunk {
  type: string;
  content?: string;
  toolCall?: { id: string; name: string; arguments: string };
}

function toolCallChunk(): Chunk {
  return {
    type: "tool_call",
    toolCall: {
      id: "t1",
      name: "read_file",
      arguments: JSON.stringify({ path: "package.json" }),
    },
  };
}

function makeHost(chunks: Chunk[], added: string[]): LlmPhaseHost {
  const deps = {
    contextManager: {
      getEstimatedTokens: () => 0,
      getMessageCount: () => 0,
      addMessage: (m: { content: string }) => added.push(m.content),
      calibrate: () => {},
      thinkingLevel: "",
    },
    pluginManager: {
      runOnText: (_ctx: unknown, chunk: string) => chunk,
      runOnMeta: () => undefined,
      runOnAfterThink: () => {},
    },
    logger: { logLLMRequest: () => {}, logLLMResponse: () => {}, diagnostic: () => {} },
    llmProvider: {
      chat: async function* () {
        for (const chunk of chunks) yield chunk;
        yield { type: "done" as const };
      },
    },
    config: { model: "m", showReasoning: false, reasoning: {} },
    sessionManager: { getActiveMeta: () => undefined },
  };
  return {
    deps: deps as never,
    policyState: {} as never,
    probePassed: true,
    reasoningState: {} as never,
    isShutdownRequested: () => false,
    getAbortSignal: () => undefined,
    emitPhase: () => {},
  };
}

async function run(
  host: LlmPhaseHost,
  state: LoopState,
  history: NarrationHistoryMessage[] = [],
) {
  return runLlmPhase(host, {
    state,
    slog: { logReasoningControl: () => {}, logError: () => {} } as never,
    input: "read package.json",
    history: history as never,
    allToolsForBudget: [],
    tokenTracker: {
      beginIteration: () => ({}),
      recordApiUsage: () => {},
      addCompletionChars: () => {},
      finishCall: () => 0,
      logUsage: () => {},
    } as never,
    reasoningResolver: { resolve: () => ({ level: undefined }) } as never,
  });
}

describe("shouldGateNarration", () => {
  it("гейтит молчаливый пакет под бюджетом повторов", () => {
    expect(shouldGateNarration("", 0)).toBe(true);
    expect(shouldGateNarration("   ", 1)).toBe(true);
  });

  it("не гейтит молчаливый пакет после бюджета", () => {
    expect(shouldGateNarration("", NARRATION_GATE_RETRIES)).toBe(false);
  });

  it("не гейтит пакет с narration", () => {
    expect(shouldGateNarration("проверяю файлы", 0)).toBe(false);
    expect(shouldGateNarration("x".repeat(MIN_NARRATION_CHARS), 0)).toBe(false);
  });
});

describe("narration в том же ходе", () => {
  it("засчитывает строку из предыдущего assistant-сообщения", () => {
    const history = [
      { role: "user", content: "пересмотри задачи" } satisfies NarrationHistoryMessage,
      { role: "assistant", content: "Смотрю задачи и код." } satisfies NarrationHistoryMessage,
      { role: "tool", content: "..." } satisfies NarrationHistoryMessage,
    ];
    expect(hasTurnNarration(history)).toBe(true);
    expect(shouldGateNarration("", 0, history)).toBe(false);
  });

  it("гейтит первый пакет, если narration в ходе ещё не было", () => {
    const history = [{ role: "user", content: "пересмотри задачи" }];
    expect(shouldGateNarration("", 0, history)).toBe(true);
  });

  it("не путает системную директиву с narration пользователя", () => {
    const history = [
      { role: "user", content: "пересмотри задачи" },
      { role: "user", content: "<system-summary>STUCK: ...</system-summary>" },
    ];
    expect(hasTurnNarration(history)).toBe(false);
  });

  it("не засчитывает narration из прошлого хода", () => {
    const history = [
      { role: "user", content: "прошлый ход" },
      { role: "assistant", content: "Прошлая строка narration." },
      { role: "user", content: "новый ход" },
      { role: "tool", content: "..." },
    ];
    expect(hasTurnNarration(history)).toBe(false);
  });
});

describe("narration-gate в фазе LLM", () => {
  it("молчаливый пакет возвращается модели и не считается вызовом", async () => {
    const added: string[] = [];
    const host = makeHost([toolCallChunk()], added);
    const state = createLoopState();
    state.iteration = 1;

    const outcome = await run(host, state);

    expect(outcome.kind).toBe("continue");
    expect(state.consecutiveSilentBatches).toBe(1);
    expect(state.narrationNudged).toBe(true);
    // Детекция повторов не должна запомнить гейтированный вызов.
    expect(state.lastToolSignature).toBe("");
    expect(added).toContain(
      `<system-summary>${t("exec.narration_required", { count: "1" })}</system-summary>`,
    );
  });

  it("второй молчаливый пакет тоже возвращается", async () => {
    const added: string[] = [];
    const host = makeHost([toolCallChunk()], added);
    const state = createLoopState();
    state.iteration = 1;

    await run(host, state);
    const second = await run(host, state);

    expect(second.kind).toBe("continue");
    expect(state.consecutiveSilentBatches).toBe(NARRATION_GATE_RETRIES);
  });

  it("после бюджета отдаёт пакет дальше (fail-safe)", async () => {
    const added: string[] = [];
    const host = makeHost([toolCallChunk()], added);
    const state = createLoopState();
    state.iteration = 1;

    await run(host, state);
    await run(host, state);
    const third = await run(host, state);

    expect(third.kind).toBe("ok");
    expect(third.kind === "ok" ? third.toolCalls.length : 0).toBe(1);
    // Инкремент серии на исполненном пакете делает applyBatchSignals, не фаза.
    expect(state.consecutiveSilentBatches).toBe(NARRATION_GATE_RETRIES);
  });

  it("молчаливый пакет после narration в ходе исполняется сразу", async () => {
    const added: string[] = [];
    const host = makeHost([toolCallChunk()], added);
    const state = createLoopState();
    state.iteration = 1;
    const history: NarrationHistoryMessage[] = [
      { role: "user", content: "пересмотри package.json" },
      { role: "assistant", content: "Смотрю package.json." },
      { role: "tool", content: "..." },
    ];

    const outcome = await run(host, state, history);

    expect(outcome.kind).toBe("ok");
    expect(outcome.kind === "ok" ? outcome.toolCalls.length : 0).toBe(1);
    expect(state.consecutiveSilentBatches).toBe(0);
    expect(added).not.toContain(
      `<system-summary>${t("exec.narration_required", { count: "1" })}</system-summary>`,
    );
  });

  it("narration перед вызовом исполняется сразу и сбрасывает серию", async () => {
    const added: string[] = [];
    const host = makeHost(
      [{ type: "text", content: "Читаю package.json" }, toolCallChunk()],
      added,
    );
    const state = createLoopState();
    state.iteration = 1;
    state.consecutiveSilentBatches = 1;

    const outcome = await run(host, state);

    expect(outcome.kind).toBe("ok");
    expect(state.consecutiveSilentBatches).toBe(0);
    expect(state.narrationNudged).toBe(false);
  });
});
