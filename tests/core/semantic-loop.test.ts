/**
 * Регресс GYM-RAT: модель 40 раз повторяла одну и ту же цель разными
 * обёртками (`python -c ...`, `subprocess.run(...)`, `check_db.py`).
 * Exact-key дедуп видел 41 уникальную команду; семантическая цель — одну.
 * После 8 попыток ход должен завершаться, а не ждать maxToolIterations.
 */
import { describe, expect, it } from "vitest";
import { createLoopState } from "../../src/core/agent/loop-state-init";
import { accumulateToolTargets, resetSemanticLoop } from "../../src/core/agent/loop-nudges";
import type { ToolCall } from "../../src/core/types";

const prefix =
  "cd backend && python -c \"import os; os.environ['DATABASE_URL']='postgresql+asyncpg://gymrat:gymrat@localhost:5433/gymrat'; ";

function bash(command: string): ToolCall {
  return { id: "b1", name: "bash", arguments: { command } } as ToolCall;
}

describe("semantic bash loop", () => {
  it("stops after 8 reworded attempts of the same target", () => {
    const state = createLoopState();
    for (let i = 0; i < 7; i++) {
      accumulateToolTargets(state, [bash(`${prefix}print(${i})\" 2>&1`)]);
      expect(state.semanticLoopStopped).toBe(false);
    }
    accumulateToolTargets(state, [bash(`${prefix}print('last')\" 2>&1`)]);
    expect(state.semanticLoopStopped).toBe(true);
  });

  it("does not count a different target", () => {
    const state = createLoopState();
    for (let i = 0; i < 7; i++) {
      accumulateToolTargets(state, [bash(`${prefix}print(${i})\" 2>&1`)]);
    }
    accumulateToolTargets(state, [bash("cd backend && python check_db.py 2>&1")]);
    expect(state.semanticLoopStopped).toBe(false);
  });

  it("file progress resets the semantic loop counter", () => {
    const state = createLoopState();
    for (let i = 0; i < 8; i++) {
      accumulateToolTargets(state, [bash(`${prefix}print(${i})\" 2>&1`)]);
    }
    expect(state.semanticLoopStopped).toBe(true);
    resetSemanticLoop(state);
    expect(state.semanticLoopStopped).toBe(false);
    expect(state.toolTargetCounts.size).toBe(0);
  });
});
