/**
 * Жёсткий стоп молчания считается по времени, а не по числу пакетов:
 * быстрый локальный агент набирал 14 пакетов за 86 с и терял ход на середине
 * проверки (ses_mxnazmfq).
 */
import { describe, it, expect } from "vitest";
import { createLoopState } from "../../src/core/agent/loop-state";
import { noteSilentBatch, resetSilenceStreak, silentStopDue } from "../../src/core/agent/silence-streak";
import { SILENT_HARD_STOP_MS } from "../../src/core/agent/constants";

describe("silent stop deadline", () => {
  it("keeps a fast burst of 14 silent batches alive", () => {
    const state = createLoopState();
    const started = 1_000_000;
    noteSilentBatch(state, started);
    state.consecutiveSilentBatches = 14;
    expect(silentStopDue(state, started + 86_000)).toBe(false);
  });

  it("stops when the user has heard nothing for the deadline", () => {
    const state = createLoopState();
    const started = 1_000_000;
    noteSilentBatch(state, started);
    state.consecutiveSilentBatches = 14;
    expect(silentStopDue(state, started + SILENT_HARD_STOP_MS)).toBe(true);
  });

  it("does not stop a turn that narrated recently", () => {
    const state = createLoopState();
    noteSilentBatch(state, 1_000_000);
    resetSilenceStreak(state, { addMessage: () => {} });
    expect(silentStopDue(state, 2_000_000)).toBe(false);
  });
});
