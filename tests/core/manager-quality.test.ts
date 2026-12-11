/**
 * Аудит ядра 2026-12-11 (Low): нулевой бюджет истории — не «загрузка 0».
 * Пустая история не должна штрафоваться; непустая при нулевом знаменателе —
 * полностью.
 */
import { describe, it, expect } from "bun:test";
import { qualityFactors } from "../../src/core/context/manager-quality";
import { createContextState } from "../../src/core/context/manager-state";

function stateWith(historyMessages: number) {
  const state = createContextState(32768);
  state.budget = { ...state.budget, history: 0 };
  for (let i = 0; i < historyMessages; i++) {
    state.messages.push({ role: "user", content: `m${i}` });
  }
  return state;
}

describe("qualityFactors with zero history budget", () => {
  it("does not penalize an empty history", () => {
    expect(qualityFactors(stateWith(0)).load).toBe(1);
  });

  it("penalizes a non-empty history when there is no room at all", () => {
    expect(qualityFactors(stateWith(1)).load).toBe(0);
  });
});
