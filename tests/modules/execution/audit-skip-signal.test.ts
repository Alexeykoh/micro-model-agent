/**
 * INV-15: «аудит не выполнялся» — исход, а не отсутствие проверки. Раньше
 * `computeFinalAudit` возвращал `null` без пометки, и в журнале нельзя было
 * отличить пропуск от «плана нет».
 */
import { describe, expect, it, vi } from "vitest";
import type { ContextManager } from "../../../src/core/context/manager";
import type { Logger } from "../../../src/logger/app-logger";
import type { SessionLogger } from "../../../src/core/session-logger";
import { AuditGate } from "../../../src/core/agent/audit-gate";
import { createLoopState } from "../../../src/core/agent/loop-state";
import {
  computeFinalAudit,
  type FinalAuditHost,
} from "../../../src/modules/execution/final-audit";
import type { Auditor } from "../../../src/modules/execution/auditor";

function emptyHost(): FinalAuditHost {
  return {
    baseDir: process.cwd(),
    tracker: null,
    completedPlan: null,
    auditor: {} as unknown as Auditor,
    store: { saveActive: () => {} } as unknown as FinalAuditHost["store"],
    auditSkipsRemaining: 0,
    mutatedThisTurn: false,
    typecheckFailures: new Map(),
    setAuditSkipsRemaining: () => {},
    flushSessionPlan: () => {},
  };
}

describe("audit skip signal", () => {
  it("marks a no-plan audit as skipped with a reason", async () => {
    const prepared = await computeFinalAudit(emptyHost());

    expect(prepared.result).toBeNull();
    expect(prepared.skippedReason).toBe("no plan to audit");
  });

  it("marks the spent skip budget as skipped", async () => {
    const tracker = {
      getPlan: () => ({ steps: [], createdAt: new Date().toISOString() }),
    } as unknown as FinalAuditHost["tracker"];
    const host = { ...emptyHost(), tracker, auditSkipsRemaining: 1 };

    const prepared = await computeFinalAudit(host);

    expect(prepared.result).toBeNull();
    expect(prepared.skippedReason).toBe("audit skip budget");
  });

  it("writes an `audit` entry with status skipped", async () => {
    const logAudit = vi.fn();
    const state = createLoopState();
    state.iteration = 1;
    const gate = new AuditGate(undefined, {
      prepare: async () => ({
        result: null,
        effects: { target: null, updates: [] },
        skippedReason: "no plan to audit",
      }),
      commit: () => {},
    });

    const verdict = await gate.evaluate({
      state,
      iteration: 1,
      maxIterations: 10,
      logger: { diagnostic: vi.fn() } as unknown as Logger,
      contextManager: {
        addMessage: vi.fn(),
        getActiveHistory: () => [],
      } as unknown as ContextManager,
      slog: { logAudit } as unknown as SessionLogger,
    });

    expect(verdict).toEqual({ action: "pass" });
    expect(logAudit).toHaveBeenCalledTimes(1);
    expect(logAudit.mock.calls[0][5]).toBe("skipped");
    expect(String(logAudit.mock.calls[0][0])).toContain("no plan to audit");
  });
});
