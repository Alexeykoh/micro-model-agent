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

function executor(added?: string[], success = true): ToolBatchExecutor {
  return new ToolBatchExecutor(
    makeToolBatchDeps({
      added,
      execute: async () => ({ success, output: success ? "ok" : "no such file" }),
    }),
  );
}

const narration = "читаю новые заметки и двигаюсь дальше";

describe("мягкий бюджет и прогресс хода (KE5QXH)", () => {
  it("продуктивный батч после бюджета продолжает ход, а повтор — финализирует", async () => {
    const added: string[] = [];
    const ex = executor(added);
    const budget = effectiveSoftToolBudget(20); // 16 вызовов
    const state = createLoopState(budget, softToolBudgetCeiling(20));

    // Ровно бюджет: раньше здесь всегда был tool-less финал и ход-продолжение.
    const first = await ex.execute(state, batch(0, budget), new Set(), narration, "", "task");
    expect(first.finalize).toBeUndefined();

    // Продолжаем продуктивную работу новых файлов — бюджет должен уступить прогрессу
    // с реальным запасом (а не выставляться ровно в текущий счётчик).
    const second = await ex.execute(state, batch(budget, budget), new Set(), narration, "", "task");
    expect(second.finalize).toBeUndefined();
    expect(state.toolCallsThisTurn).toBe(budget * 2);
    expect(state.softToolBudget).toBeGreaterThan(budget * 2);

    // Директива завершения выдаётся один раз на все расширения бюджета.
    expect(state.softBudgetNudged).toBe(true);
    expect(added.filter((m) => m.toLowerCase().includes("budget"))).toHaveLength(1);

    // Топтание на уже прочитанных файлах: защита от looping сохраняется.
    const third = await ex.execute(state, batch(0, budget), new Set(), narration, "", "task");
    expect(third.finalize).toBe("soft_tool_budget");
  });

  it("незавершённый план расширяет бюджет даже на батче без прогресса", async () => {
    const deps = makeToolBatchDeps({
      execute: async () => ({ success: false, output: "blocked" }),
    });
    deps.planPendingSteps = () => ["step 5"];
    const failed = new ToolBatchExecutor(deps);
    const budget = effectiveSoftToolBudget(20);
    const state = createLoopState(budget, softToolBudgetCeiling(20));
    state.toolCallsThisTurn = budget;
    state.softToolBudget = budget;

    const res = await failed.execute(state, batch(0, 1), new Set(), narration, "", "task");

    expect(res.finalize).toBeUndefined();
    expect(state.softToolBudget).toBeGreaterThan(budget);

    // Продление для незавершённого плана — одноразовое, а не +8 на каждом
    // следующем провальном батче до потолка.
    const again = await failed.execute(
      state,
      batch(1, state.softToolBudget - state.toolCallsThisTurn + 1),
      new Set(),
      narration,
      "",
      "task",
    );
    expect(again.finalize).toBe("soft_tool_budget");
  });

  it("неудачные вызовы без новых ключей финализируют сразу после бюджета", async () => {
    const ex = executor();
    const budget = effectiveSoftToolBudget(20);
    const state = createLoopState(budget, budget);
    state.toolCallsThisTurn = budget;
    state.softToolBudget = budget;

    const failed = executor(undefined, false);
    const res = await failed.execute(state, batch(0, 1), new Set(), narration, "", "task");
    expect(res.finalize).toBe("soft_tool_budget");
  });

  it("потолок 3× достигается последовательными расширениями и тогда останавливает", async () => {
    const ex = executor();
    const budget = effectiveSoftToolBudget(20); // 16
    const ceiling = softToolBudgetCeiling(20); // 60
    const state = createLoopState(budget, ceiling);
    const seenBudgets: number[] = [];
    let from = 0;

    for (let round = 0; round < 3; round++) {
      const res = await ex.execute(state, batch(from, budget), new Set(), narration, "", "task");
      expect(res.finalize).toBeUndefined();
      seenBudgets.push(state.softToolBudget);
      from += budget;
    }
    expect(seenBudgets).toEqual([32, 48, ceiling]);

    const over = await ex.execute(
      state,
      batch(from, ceiling - state.toolCallsThisTurn),
      new Set(),
      narration,
      "",
      "task",
    );
    expect(over.finalize).toBe("soft_tool_budget");
    expect(state.softToolBudget).toBe(ceiling);
    expect(state.toolCallsThisTurn).toBe(ceiling);
  });

  it("незакрытый план получает +8 даже после директивы soft budget", async () => {
    const deps = makeToolBatchDeps({
      execute: async () => ({ success: false, output: "blocked" }),
    });
    deps.planPendingSteps = () => ["step 3"];
    const ex = new ToolBatchExecutor(deps);
    const budget = effectiveSoftToolBudget(20);
    const state = createLoopState(budget, softToolBudgetCeiling(20));
    state.toolCallsThisTurn = budget;
    state.softToolBudget = budget;
    state.softBudgetNudged = true;

    const res = await ex.execute(state, batch(0, 1), new Set(), narration, "", "task");
    expect(res.finalize).toBeUndefined();
    expect(state.softToolBudget).toBe(state.toolCallsThisTurn + 8);
  });

  it("служебные тулы плана получают ограниченную фору сверх бюджета", async () => {
    const deps = makeToolBatchDeps({
      execute: async () => ({ success: true, output: "ok" }),
    });
    const ex = new ToolBatchExecutor(deps);
    const budget = effectiveSoftToolBudget(20);
    const state = createLoopState(budget, budget);
    state.toolCallsThisTurn = budget;
    state.softToolBudget = budget;
    const planCall = (i: number) => ({
      id: `p${i}`,
      name: "plan_step",
      arguments: { step: 1, status: "done", note: `шаг ${i}` },
    });

    const res = await ex.execute(state, [planCall(1)], new Set(), narration, "", "task");
    expect(res.finalize).toBeUndefined();
    expect(state.toolCallsThisTurn).toBe(budget + 1);
  });
});
