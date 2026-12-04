/**
 * Сигнал «ход изменил файлы» для финального аудита. `bash` судится по команде,
 * а не по факту успешного выхода: иначе `netstat`/`nvidia-smi` запускают
 * тестовый прогон проекта на ops-задаче (ses_mx75dslb).
 */
import { describe, expect, it } from "vitest";
import { toolMutatesFiles } from "../../../src/modules/execution/plugin-tool";

describe("toolMutatesFiles: сигнал мутации хода", () => {
  it.each([
    "nvidia-smi --query-gpu=memory.used --format=csv",
    "tasklist | findstr /i \"python llama\"",
    "netstat -ano | findstr \":8093\"",
    "curl -s -m 5 http://127.0.0.1:8093/health",
    "ipconfig /all",
  ])("read-only bash не мутация: %s", (command) => {
    expect(toolMutatesFiles("bash", { command })).toBe(false);
  });

  it("bash с записью — мутация", () => {
    expect(toolMutatesFiles("bash", { command: "echo hi > out.txt" })).toBe(true);
    expect(toolMutatesFiles("bash", { command: "python scripts/gen.py" })).toBe(true);
  });

  it("файловые тулы остаются мутацией", () => {
    expect(toolMutatesFiles("write_file", { path: "a.txt" })).toBe(true);
    expect(toolMutatesFiles("edit_file", { path: "a.txt" })).toBe(true);
    expect(toolMutatesFiles("create_dir", { path: "d" })).toBe(true);
  });

  it("read-only тулы — нет", () => {
    expect(toolMutatesFiles("read_file", { path: "a.txt" })).toBe(false);
    expect(toolMutatesFiles("list_dir", { path: "." })).toBe(false);
    expect(toolMutatesFiles("glob", { pattern: "*" })).toBe(false);
  });
});
