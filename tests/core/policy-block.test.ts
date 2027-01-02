import { describe, it, expect } from "vitest";
import { WIDE_SCAN_BLOCKED_CODE } from "../../src/tools/tool-result";
import { wideFilesystemScanBlock } from "../../src/tools/bash-scan-guard";
import { isPolicyBlock } from "../../src/core/agent/validation-failure";
import { recordRepeatedToolFailure } from "../../src/core/agent/failure-memory";
import { createLoopState } from "../../src/core/agent/loop-state";
import { runAfterTool } from "../../src/modules/execution/plugin-tool";
import { StuckTracker } from "../../src/modules/execution/stuck-tracker";
import { ToolBatchExecutor } from "../../src/core/agent/tool-batch";
import { makeToolBatchDeps } from "../helpers/tool-batch-deps";
import type { ToolCall } from "../../src/core/types";

const call: ToolCall = { id: "1", name: "bash", arguments: { command: "dir /b /s C:\\" } };
const blocked = {
  success: false,
  output: "Blocked: recursive scan",
  errorMeta: { code: WIDE_SCAN_BLOCKED_CODE },
};

describe("policy block of the wide-scan guard", () => {
  it("is marked in errorMeta and recognized by isPolicyBlock", () => {
    const res = wideFilesystemScanBlock({ baseDir: "/project" } as never, "dir /b /s C:\\", "/project");
    expect(res?.success).toBe(false);
    expect(res?.errorMeta?.code).toBe(WIDE_SCAN_BLOCKED_CODE);
    expect(isPolicyBlock(res!)).toBe(true);
  });

  it("is not counted as a tool failure or written to error memory", () => {
    const state = createLoopState();
    const deps = {
      contextManager: { addMessage: () => {} } as never,
      logger: { diagnostic: () => {} } as never,
    };
    for (let i = 0; i < 4; i++) recordRepeatedToolFailure(state, call, blocked, deps);
    expect(state.disabledTools.has("bash")).toBe(false);
    expect(state.toolFailureCounts.get("bash")?.count ?? 0).toBe(0);
    expect(state.wastefulToolCalls).toBe(0);
  });

  it("does not feed the stuck tracker", () => {
    const tracker = new StuckTracker();
    runAfterTool({ stuckDetector: tracker } as never, {} as never, call, blocked);
    expect(tracker.consecutiveFailures).toBe(0);
    expect(tracker.toolErrors.size).toBe(0);
  });

  it("does not increment consecutive tool failures in a batch", async () => {
    const state = createLoopState();
    const ex = new ToolBatchExecutor(makeToolBatchDeps({ execute: async () => blocked }));
    await ex.execute(state, [call], new Set(), "", "", "task");
    expect(state.consecutiveToolFailures).toBe(0);
    expect(state.toolFailureCounts.get("bash")?.count ?? 0).toBe(0);
  });
});
