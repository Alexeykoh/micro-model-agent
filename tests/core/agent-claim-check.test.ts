import { describe, it, expect, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HallucinationGate } from "../../src/core/agent/hallucination-gate";
import { HallucinationDetector } from "../../src/core/hallucination/detector";
import { createLoopState } from "../../src/core/agent/loop-state";
import { ToolCallRunner } from "../../src/core/agent/tool-batch-calls";
import { ContextManager } from "../../src/core/context/manager";
import {
  clearToolResultData,
  recallToolResultData,
  rememberToolResultData,
} from "../../src/core/context/tool-result-data";
import { toolResultEntry } from "../../src/core/session-log-messages";
import { toolMessage } from "../../src/core/session-log-io";

function gateDeps(
  history: Array<{ role: string; name?: string; content?: unknown; success?: boolean }>,
  textContent = "✅ MMA 2.8.0 опубликована на npm",
  artifacts?: Array<{ path: string; exists: boolean; parseError?: string }>,
) {
  const added: Array<{ role: string; content: string }> = [];
  return {
    deps: {
      state: createLoopState(),
      textContent,
      input: "опубликуй на npm",
      exitOnComplete: false,
      hasFinalAudit: false,
      logger: {
        debug: () => {},
        info: () => {},
        warn: () => {},
        error: () => {},
        diagnostic: () => {},
      },
      contextManager: {
        addMessage: (m: { role: string; content: string }) => {
          added.push(m);
        },
        getActiveHistory: () => history,
      },
      onMeta: undefined,
      onChunk: undefined,
      verbose: false,
      artifacts,
    } as any,
    added,
  };
}

const detectorStub = {
  validate: () => ({ status: "pass" as const }),
  getConfidenceCheck: () => ({ setPreviousResponse: () => {} }),
} as any;

describe("HallucinationGate success-claim check", () => {
  it("retries once on a contradicted claim, then accepts (fail-open)", async () => {
    const { deps, added } = gateDeps([
      { role: "tool", name: "bash", content: '{"latest": "2.5.0"}', success: true },
      { role: "tool", name: "bash", content: "npm error 404 No match found", success: false },
    ]);
    const gate = new HallucinationGate(detectorStub);
    const first = await gate.evaluate(deps);
    expect(first.action).toBe("retry");
    expect(
      added.some(
        (m) =>
          m.content.includes("process") ||
          m.content.includes("claim") ||
          m.content.includes("успех"),
      ),
    ).toBe(true);

    const second = await gate.evaluate(deps);
    expect(second.action).toBe("accept");
  });

  it("accepts file names observed in tool output outside the workspace (ses_myeteja8)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-hall-ground-"));
    try {
      const detector = new HallucinationDetector(dir);
      const gate = new HallucinationGate(detector);
      const { deps } = gateDeps(
        [
          {
            role: "tool",
            name: "bash",
            content: "CHANGELOG.md 173283\nREADME.md 23523",
            success: true,
          },
        ],
        "Локально рядом лежат CHANGELOG.md и README.md.",
      );
      expect(await gate.evaluate(deps)).toEqual({ action: "accept" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts immediately when evidence is clean", async () => {
    const { deps } = gateDeps([
      { role: "tool", name: "bash", content: "2644 pass, 0 fail", success: true },
    ]);
    const gate = new HallucinationGate(detectorStub);
    const verdict = await gate.evaluate({ ...deps, textContent: "Done, all green" });
    expect(verdict.action).toBe("accept");
  });

  it("retries a 'valid' claim about an unparseable artifact, then accepts (fail-open)", async () => {
    const { deps, added } = gateDeps(
      [{ role: "tool", name: "write_file", content: "written", success: true }],
      "Готово! Файл schema.drawio создан, валидный XML.",
      [{ path: "schema.drawio", exists: true, parseError: "Mismatched tag (line 1)" }],
    );
    const gate = new HallucinationGate(detectorStub);
    const first = await gate.evaluate(deps);
    expect(first.action).toBe("retry");
    expect(added.some((m) => m.content.includes("schema.drawio"))).toBe(true);

    const second = await gate.evaluate(deps);
    expect(second.action).toBe("accept");
  });

  it("retries framed-as-executed output with no execution tool behind it", async () => {
    const { deps } = gateDeps(
      [{ role: "tool", name: "write_file", content: "written", success: true }],
      "Покажу вывод программы текстом:\n```\n1 2 Fizz\n```",
    );
    const gate = new HallucinationGate(detectorStub);
    const verdict = await gate.evaluate(deps);
    expect(verdict.action).toBe("retry");
  });

  it("emits retract and logs claim_retry when a claim forces a re-answer", async () => {
    // Отклонённый черновик уже отстримлен: без retract клиенты покажут дубль.
    const { deps } = gateDeps([
      { role: "tool", name: "bash", content: '{"latest": "2.5.0"}', success: true },
      { role: "tool", name: "bash", content: "npm error 404 No match found", success: false },
    ]);
    const onMeta = vi.fn();
    const logClaimRetry = vi.fn();
    const gate = new HallucinationGate(detectorStub);
    const verdict = await gate.evaluate({ ...deps, onMeta, slog: { logClaimRetry } });
    expect(verdict.action).toBe("retry");
    expect(onMeta).toHaveBeenCalledWith(
      expect.any(String),
      "retract",
      expect.objectContaining({ source: "hallucination", verdict: "success" }),
    );
    expect(logClaimRetry).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "success", iteration: expect.any(Number) }),
    );
  });

  it("gives each claim class its own retry budget", async () => {
    // One consumed success-claim retry must not shield an artifact lie in a
    // later answer (observed live: fizzbuzz_output.txt claimed while missing).
    const { deps } = gateDeps(
      [{ role: "tool", name: "bash", content: "npm error 404", success: false }],
      "✅ Опубликовано. Файл out.txt создан.",
      [{ path: "out.txt", exists: false }],
    );
    const gate = new HallucinationGate(detectorStub);
    const first = await gate.evaluate(deps);
    expect(first.action).toBe("retry");
    // Success budget exhausted, artifact budget fresh → still retries.
    const second = await gate.evaluate(deps);
    expect(second.action).toBe("retry");
    // Both budgets exhausted → fail-open accept.
    const third = await gate.evaluate(deps);
    expect(third.action).toBe("accept");
  });
});

describe("tool result data seam", () => {
  it("remembers data.fullPath without putting it into the model message", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-tool-data-"));
    clearToolResultData();
    try {
      const cm = new ContextManager(32768);
      const call = { id: "call-wire-1", name: "web_fetch", arguments: { url: "https://x" } };
      const runner = new ToolCallRunner({
        deps: {
          config: { session: { autoSave: false }, model: "", provider: { type: "" } },
          pluginManager: { runOnToolEnd() {}, runOnMeta: (_ctx: unknown, chunk: string) => chunk },
          contextManager: cm,
          logger: { diagnostic() {}, debug() {}, info() {}, warn() {}, error() {} },
          costTracker: { total: 0 },
          memoryStore: undefined,
          baseDir: dir,
          compactionService: { compactAfterTool: async () => {} },
          setScope() {},
          getAbortSignal: () => undefined,
          isShutdownRequested: () => false,
        } as never,
        state: createLoopState(),
        iteration: 1,
        toolCalls: [call],
        boundedToolNames: new Set(),
        summaries: [],
        digestMode: "off",
        answeredToolCallIds: new Set(),
      } as never);

      await runner.finalize(call as never, {
        result: {
          success: true,
          output: "preview",
          display: "",
          data: { fullPath: "tmp/web-pages/s1/a.txt", fullLines: 10 },
        },
        duration: 1,
        tokensBeforeTool: 0,
        costBeforeTool: 0,
        shutdown: false,
      });

      expect(recallToolResultData("call-wire-1")?.fullPath).toBe("tmp/web-pages/s1/a.txt");
      const msg = cm.getActiveHistory().find((m) => m.role === "tool");
      expect(JSON.stringify(msg)).not.toContain("fullPath");
    } finally {
      clearToolResultData();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not leak data.fullPath into session.jsonl or history.jsonl", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-tool-log-"));
    clearToolResultData();
    try {
      const cm = new ContextManager(32768);
      const call = { id: "call-log-1", name: "web_fetch", arguments: { url: "https://x" } };
      let logged: { success: boolean; output: string } | undefined;
      const slog = {
        logToolResult: (
          _call: unknown,
          result: { success: boolean; output: string },
        ) => {
          logged = result;
        },
      };
      const runner = new ToolCallRunner({
        deps: {
          config: { session: { autoSave: true }, model: "", provider: { type: "" } },
          pluginManager: { runOnToolEnd() {}, runOnMeta: (_ctx: unknown, chunk: string) => chunk },
          contextManager: cm,
          logger: { diagnostic() {}, debug() {}, info() {}, warn() {}, error() {} },
          costTracker: { total: 0 },
          memoryStore: undefined,
          baseDir: dir,
          compactionService: { compactAfterTool: async () => {} },
          setScope() {},
          getAbortSignal: () => undefined,
          isShutdownRequested: () => false,
        } as never,
        state: createLoopState(),
        iteration: 1,
        toolCalls: [call],
        boundedToolNames: new Set(),
        summaries: [],
        digestMode: "off",
        answeredToolCallIds: new Set(),
        slog,
      } as never);

      await runner.finalize(call as never, {
        result: {
          success: true,
          output: "preview",
          display: "",
          data: { fullPath: "tmp/web-pages/s1/secret.txt", fullLines: 10 },
        },
        duration: 1,
        tokensBeforeTool: 0,
        costBeforeTool: 0,
        shutdown: false,
      });

      expect(logged).toBeDefined();
      const entry = toolResultEntry(call as never, logged!, 1, 1, undefined, undefined);
      const history = toolMessage(call.name, logged!.output, undefined);
      for (const line of [JSON.stringify(entry), JSON.stringify(history)]) {
        expect(line).not.toContain("fullPath");
        expect(line).not.toContain("secret.txt");
        expect(line).not.toContain('"data"');
      }
    } finally {
      clearToolResultData();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("isolates the seam between sessions with the same tool call id", () => {
    clearToolResultData();
    try {
      rememberToolResultData("same-id", { fullPath: "a.txt" }, "session-A");
      rememberToolResultData("same-id", { fullPath: "b.txt" }, "session-B");

      expect(recallToolResultData("same-id", "session-A")?.fullPath).toBe("a.txt");
      expect(recallToolResultData("same-id", "session-B")?.fullPath).toBe("b.txt");
      expect(recallToolResultData("same-id")?.fullPath).toBeUndefined();
    } finally {
      clearToolResultData();
    }
  });
});
