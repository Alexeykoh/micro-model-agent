// LM-1/2 + INV-R12: fixed-режим согласуется только с объявленным списком,
// живая проба поддержки больше не гейтит уровень.
import { describe, it, expect } from "vitest";
import { negotiateReasoningLevel } from "../../src/core/agent/reasoning-negotiation";
import { ReasoningEffortResolver } from "../../src/core/agent/reasoning-resolver";
import { createLoopState } from "../../src/core/agent/loop-state";
import { DIAGNOSTIC_EVENTS } from "../../src/output/types";

it("registers reasoning_degraded as an observable fail-open signal", () => {
  expect(DIAGNOSTIC_EVENTS).toContain("reasoning_degraded");
});

const deps = () => ({
  state: createLoopState(),
  policyState: { level: "low" } as never,
  reasoningConfig: { mode: "minimal" as const },
  reasoningStrategy: undefined,
  reasoningLevels: undefined,
  reasoningState: { manual: false, level: "low", overrideIteration: -1 } as never,
});

describe("reasoning negotiation", () => {
  it("drops fixed level when no granular levels are declared", () => {
    const r = negotiateReasoningLevel("minimal", []);
    expect(r.level).toBeUndefined();
    expect(r.cause).toBe("no granular levels");
  });

  it("keeps a fixed level without a probe (declaration is authoritative)", () => {
    expect(negotiateReasoningLevel("minimal", undefined).level).toBe("minimal");
    expect(negotiateReasoningLevel("low", ["low", "high"]).level).toBe("low");
  });

  it("resolver applies the same rule in fixed mode", () => {
    // Неизвестный список — уровень остаётся (решает провайдер).
    const result = new ReasoningEffortResolver().resolve(deps());
    expect(result.level).toBe("minimal");
    expect(result.source).toBe("fixed");

    // Объявлен пустой список — уровня нет.
    const empty = new ReasoningEffortResolver().resolve({ ...deps(), reasoningLevels: [] });
    expect(empty.level).toBeUndefined();
    expect(empty.source).toBe("fixed");
  });
});
