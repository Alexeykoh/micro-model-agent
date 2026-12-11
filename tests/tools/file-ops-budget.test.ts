// Guard: бюджет файловых операций виден модели до блокировки (6 ×
// "Maximum file operations exceeded" в сессии ses_mwmeoln9).
import { describe, it, expect, vi } from "vitest";
import { fileOpsBudgetNote, FILE_OPS_WARN_REMAINING } from "../../src/tools/file-ops-budget";
import { finalizeToolResult } from "../../src/tools/executor-result";
import { ToolExecutor } from "../../src/tools/executor";
import { ToolRegistry } from "../../src/tools/registry";
import type { ToolContext, ToolCall, ToolResult } from "../../src/tools/types";
import type { RegisteredTool } from "../../src/tools/registry";

function ctx(count: number, max = 100): ToolContext {
  return {
    config: { security: { maxFileOperations: max } },
    fileOperationsCount: count,
  } as unknown as ToolContext;
}

const call = { name: "write_file", arguments: { path: "src/a.ts" } } as ToolCall;

describe("видимый бюджет файловых операций", () => {
  it("молчит, когда остатка много", () => {
    expect(fileOpsBudgetNote(ctx(50), call)).toBe("");
  });

  it("предупреждает заранее и называет остаток", () => {
    const note = fileOpsBudgetNote(ctx(100 - FILE_OPS_WARN_REMAINING), call);
    expect(note).toContain(String(FILE_OPS_WARN_REMAINING));
    expect(note).toContain("100");
  });

  it("на пределе требует завершиться без новых правок", () => {
    const note = fileOpsBudgetNote(ctx(100), call);
    expect(note.toLowerCase()).toContain("finish");
  });

  it("не трогает не-файловые тулы", () => {
    expect(fileOpsBudgetNote(ctx(100), { name: "bash" } as ToolCall)).toBe("");
  });

  it("executor добавляет заметку к результату файлового тула", () => {
    const tool = { name: "write_file" } as RegisteredTool;
    const result = { success: true, output: "ok" } as ToolResult;
    const out = finalizeToolResult(ctx(100), tool, call, result);
    expect(out.output).toContain("file operations");
  });

  it("create_dir (а не create-dir) входит в бюджет (W2)", () => {
    expect(fileOpsBudgetNote(ctx(100), { name: "create_dir" } as ToolCall)).not.toBe("");
    expect(fileOpsBudgetNote(ctx(100), { name: "download_file" } as ToolCall)).not.toBe("");
  });
});

describe("executor ведёт бюджет fs-write тулов без своего счётчика (W2)", () => {
  function setup(count: number, max = 100) {
    const registry = new ToolRegistry();
    const handler = vi.fn(async () => ({ success: true, output: "ok" }));
    registry.register({
      name: "remote_save",
      description: "d",
      parameters: { type: "object", properties: {} },
      security: { caps: [{ fs: "write" }] },
      handler,
    });
    const toolCtx = {
      baseDir: process.cwd(),
      config: { security: { maxFileOperations: max, paths: { enabled: false, denied: [], allowed: [] } } },
      logger: {
        info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
        logToolCall: vi.fn(), logToolOutput: vi.fn(),
      },
      fileOperationsCount: count,
    } as unknown as ToolContext;
    const executor = new ToolExecutor(registry, toolCtx, { getAllPlugins: () => [] });
    return { executor, handler, toolCtx };
  }

  it("блокирует fs-write тул на пределе, не вызывая хендлер", async () => {
    const { executor, handler } = setup(100);
    const res = await executor.execute({ id: "1", name: "remote_save", arguments: {} });
    expect(res.blocked).toBe(true);
    expect(res.output).toContain("Maximum file operations");
    expect(handler).not.toHaveBeenCalled();
  });

  it("инкрементирует счётчик после успешной операции", async () => {
    const { executor, toolCtx } = setup(0);
    const res = await executor.execute({ id: "1", name: "remote_save", arguments: {} });
    expect(res.success).toBe(true);
    expect(toolCtx.fileOperationsCount).toBe(1);
  });
});
