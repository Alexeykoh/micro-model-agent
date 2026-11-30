// KE5QXH: мягкий бюджет не должен обрывать продуктивный ход — только топтание.
import { describe, it, expect } from "vitest";
import { ToolBatchExecutor } from "../../src/core/agent/tool-batch";
import { createLoopState } from "../../src/core/agent/loop-state";
import {
  effectiveSoftToolBudget,
  softToolBudgetCeiling,
} from "../../src/core/agent/tool-batch-budget";
import { makeToolBatchDeps } from "../helpers/tool-batch-deps";

const call = (i: number) => ({
  id: `c${i}`,
  name: "read_file",
  arguments: { path: `note-${i}.txt` },
});

const batch = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => call(from + i));

function executor(): ToolBatchExecutor {
  return new ToolBatchExecutor(
    makeToolBatchDeps({ execute: async () => ({ success: true, output: "ok" }) }),
  );
}

describe("мягкий бюджет и прогресс хода (KE5QXH)", () => {
  it("продуктивный батч после бюджета продолжает ход, а повтор — финализирует", async () => {
    const ex = executor();
    const budget = effectiveSoftToolBudget(20); // 16 вызовов
    const state = createLoopState(budget, softToolBudgetCeiling(20));
    const narration = "читаю заметки и двигаюсь дальше";

    // Ровно бюджет: раньше здесь всегда был tool-less финал и ход-продолжение.
    const first = await ex.execute(state, batch(0, budget), new Set(), narration, "", "task");
    expect(first.finalize).toBeUndefined();

    // Продолжаем продуктивную работу новых файлов — бюджет должен уступить прогрессу.
    const second = await ex.execute(state, batch(budget, 8), new Set(), narration, "", "task");
    expect(second.finalize).toBeUndefined();
    expect(state.toolCallsThisTurn).toBe(budget + 8);

    // Топтание на уже прочитанных файлах: protection от looping сохраняется.
    const third = await ex.execute(state, batch(0, 8), new Set(), narration, "", "task");
    expect(third.finalize).toBe("soft_tool_budget");
  });

  it("жёсткий потолок останавливает даже продуктивные батчи", async () => {
    const ex = executor();
    const budget = effectiveSoftToolBudget(20);
    const ceiling = softToolBudgetCeiling(20);
    const state = createLoopState(budget, ceiling);
    state.softToolBudget = ceiling;
    state.toolCallsThisTurn = ceiling - 1;

    const res = await ex.execute(state, batch(0, 1), new Set(), "читаю последний файл", "", "task");
    expect(res.finalize).toBe("soft_tool_budget");
    expect(state.toolCallsThisTurn).toBe(ceiling);
  });
});
