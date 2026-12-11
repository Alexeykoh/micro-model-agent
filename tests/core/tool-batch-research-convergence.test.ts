import { describe, it, expect } from "vitest";
import type { ToolCall, ToolResult } from "../../src/tools/types";
import { ToolBatchExecutor } from "../../src/core/agent/tool-batch";
import { createLoopState } from "../../src/core/agent/loop-state";
import { MAX_RESEARCH_BATCHES } from "../../src/core/agent/constants";
import { makeToolBatchDeps } from "../helpers/tool-batch-deps";

type Execute = (call: ToolCall) => ToolResult | Promise<ToolResult>;

/** Успешный вызов: результат есть (контент доставлен модели). */
const withResult: Execute = async () => ({ success: true, output: "content" });
/** Веб-батч без результата; локальные тулы при этом успешны. */
const webWithoutResult: Execute = async (call) =>
  call.name.startsWith("web_")
    ? { success: false, output: "" }
    : { success: true, output: "out" };

// Session ses_mv44qabg_s1przq: 42 web_search + 36 web_fetch in one turn with no
// artifact. A long run of web-only batches now yields a one-time "converge"
// directive (no hard stop — the project already reverted a broad read-only
// budget; this set is external-web only and resets on any non-web tool).
function makeCase(execute: Execute = withResult) {
  const added: string[] = [];
  const deps = makeToolBatchDeps({ execute, added });
  const ex = new ToolBatchExecutor(deps);
  const state = createLoopState();
  let seq = 0;
  const run = (name: string, exec: Execute = execute) => {
    deps.toolExecutor.execute = (call: ToolCall) => exec(call);
    // Изолируем research-сигнал от соседнего failed-batch хард-стопа: он
    // срабатывает на том же пороге (6) и возвращает до research-блока.
    state.consecutiveFailedBatches = 0;
    state.consecutiveToolFailures = 0;
    return ex.execute(
      state,
      [{ id: String(++seq), name, arguments: { q: `x${seq}` } }],
      new Set(),
      "",
      "",
      "task",
    );
  };
  return { added, state, run };
}

const isConverge = (m: string): boolean =>
  m.includes("web lookups") || m.includes("веб-запросов");

describe("ToolBatchExecutor web-research convergence", () => {
  it(`directs convergence after ${MAX_RESEARCH_BATCHES} web-only batches without a result`, async () => {
    const { added, state, run } = makeCase(webWithoutResult);
    for (let n = 0; n < MAX_RESEARCH_BATCHES - 1; n++) await run("web_search");
    expect(state.consecutiveResearchBatches).toBe(MAX_RESEARCH_BATCHES - 1);
    expect(added.some(isConverge)).toBe(false);

    await run("web_fetch");
    expect(state.consecutiveResearchBatches).toBe(MAX_RESEARCH_BATCHES);
    expect(added.some(isConverge)).toBe(true);
  });

  it("keeps the streak on a single interleaved local read (§1.4)", async () => {
    const { added, run, state } = makeCase(webWithoutResult);
    for (let n = 0; n < MAX_RESEARCH_BATCHES - 1; n++) {
      await run("web_search");
      await run("read_file");
    }
    // Чередование web → read не обнуляет серию: иначе директива недостижима.
    expect(state.consecutiveResearchBatches).toBe(MAX_RESEARCH_BATCHES - 1);
    await run("web_fetch");
    expect(added.some(isConverge)).toBe(true);
  });

  it("resets the streak after two non-web batches with a result", async () => {
    const { added, run, state } = makeCase(webWithoutResult);
    for (let n = 0; n < MAX_RESEARCH_BATCHES; n++) await run("web_search");
    expect(added.some(isConverge)).toBe(true);
    await run("read_file");
    expect(state.consecutiveResearchBatches).toBe(MAX_RESEARCH_BATCHES);
    await run("write_file");
    expect(state.consecutiveResearchBatches).toBe(0);
    expect(state.researchNudged).toBe(false);
  });

  it("emits the directive only once per streak", async () => {
    const { added, run } = makeCase(webWithoutResult);
    for (let n = 0; n < MAX_RESEARCH_BATCHES + 4; n++) await run("web_search");
    expect(added.filter(isConverge)).toHaveLength(1);
  });

  it("does not count successful web batches with content as research without a result", async () => {
    const { added, run, state } = makeCase(withResult);
    for (let n = 0; n < MAX_RESEARCH_BATCHES + 2; n++) await run("web_fetch");
    expect(state.consecutiveResearchBatches).toBe(0);
    expect(added.some(isConverge)).toBe(false);
  });

  it("does not reset the streak on a successful web batch between local reads", async () => {
    const { added, run, state } = makeCase(webWithoutResult);
    await run("web_search"); // без результата — серия началась
    await run("read_file"); // один не-web батч с результатом
    await run("web_fetch", withResult); // успешный веб-батч: серию не питает и не сбрасывает
    await run("read_file"); // не два ПОДРЯД не-web батча — сброса нет
    expect(state.consecutiveResearchBatches).toBe(1);
    expect(added.some(isConverge)).toBe(false);
  });
});
