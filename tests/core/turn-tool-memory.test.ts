/** disabledTools и счётчики падений не переживают границу хода (ses_mxmul015). */
import { describe, expect, it } from "vitest";
import { createLoopState } from "../../src/core/agent/loop-state";
import { resetTurnToolMemory } from "../../src/core/agent/failure-memory";

describe("turn tool memory", () => {
  it("clears disabled tools and failure counters at turn start", () => {
    const state = createLoopState();
    state.disabledTools.add("bash");
    state.schemaDisabledTools.add("bash");
    state.toolDisabledNudged.add("bash");
    state.succeededToolsThisTurn.add("read_file");
    state.toolFailureCounts.set("bash", { count: 3, error: "Traceback", samples: [] });
    state.memoryRuleRecorded.add("bash");
    state.wastefulToolCalls = 2;

    resetTurnToolMemory(state);

    expect(state.disabledTools.size).toBe(0);
    expect(state.schemaDisabledTools.size).toBe(0);
    expect(state.toolDisabledNudged.size).toBe(0);
    expect(state.succeededToolsThisTurn.size).toBe(0);
    expect(state.toolFailureCounts.size).toBe(0);
    expect(state.memoryRuleRecorded.size).toBe(0);
    expect(state.wastefulToolCalls).toBe(0);
  });
});
