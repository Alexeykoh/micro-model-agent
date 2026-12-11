// INV-R10/R12: декларация reasoning + дефолт + поле ответа.
import { describe, it, expect } from "vitest";
import { declaredReasoningCapabilities } from "../../src/llm/openai-compat-reasoning";
import { completionToChunks } from "../../src/llm/openai-completion";
import { ReasoningEffortResolver } from "../../src/core/agent/reasoning-resolver";
import { createLoopState } from "../../src/core/agent/loop-state";

describe("declaredReasoningCapabilities", () => {
  it("reads supported/effort/toggle/default/budget/responseField", () => {
    const caps = declaredReasoningCapabilities({
      capabilities: {
        reasoning: {
          supported: true,
          effort: ["low", "high"],
          default: "high",
          budget: { min: 100, max: 2000 },
        },
      },
      api: {
        "chat-completions": {
          compatibility: { reasoning_field: "thinking_text" },
        },
      },
    });
    expect(caps).toMatchObject({
      reasoningStrategy: "openai-effort",
      reasoningOff: false,
      reasoningLevels: ["low", "high"],
      reasoningDefault: "high",
      reasoningBudget: { min: 100, max: 2000 },
      reasoningField: "thinking_text",
    });
  });

  it("reads an explicit toggle as the off-switch", () => {
    const caps = declaredReasoningCapabilities({
      capabilities: { reasoning: { supported: true, toggle: true, effort: ["low", "high"] } },
    });
    expect(caps.reasoningOff).toBe(true);
  });
});

describe("reasoning response fields", () => {
  const base = {
    choices: [{ message: { content: "answer", reasoning_text: "think" } }],
  };

  it("reads reasoning_text from the standard response", () => {
    const chunks = completionToChunks(base, "openai", 1024);
    expect(chunks).toContainEqual({ type: "reasoning", content: "think" });
  });

  it("reads a provider-specific reasoning field", () => {
    const chunks = completionToChunks(
      { choices: [{ message: { content: "answer", deep_thought: "hmm" } }] },
      "openai",
      1024,
      "deep_thought",
    );
    expect(chunks).toContainEqual({ type: "reasoning", content: "hmm" });
  });
});

describe("catalog default level", () => {
  it("uses reasoningDefault when baseline is not configured", () => {
    const state = createLoopState();
    state.iteration = 1;
    const result = new ReasoningEffortResolver().resolve({
      state,
      policyState: { level: "low" } as never,
      reasoningConfig: { mode: "auto", min: "low", max: "xhigh", overrideCooldown: 0 },
      reasoningStrategy: "openai-effort",
      reasoningLevels: ["low", "high"],
      reasoningDefault: "high",
      reasoningState: { level: "low", overrideIteration: -1, manual: false },
    });
    expect(result.level).toBe("high");
  });
});
