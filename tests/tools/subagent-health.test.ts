/**
 * A7: счётчики здоровья прогона субагента (тулы, чтения, запись, блоки) и
 * эвристика «аналитическая задача».
 */
import { describe, it, expect } from "vitest";
import {
  EMPTY_HEALTH,
  emptyRunFailure,
  healthLine,
  recordToolOutcome,
  requiresFileEvidence,
  type RunHealth,
} from "../../src/tools/subagent-health";

function health(): RunHealth {
  return { ...EMPTY_HEALTH };
}

describe("subagent run health", () => {
  it("counts successful and failed tools, reads and writes", () => {
    const h = health();
    recordToolOutcome(h, "read_file", true, "content");
    recordToolOutcome(h, "grep", true, "match");
    recordToolOutcome(h, "write_file", true, "ok");
    recordToolOutcome(h, "read_file", false, "ENOENT");
    expect(h).toMatchObject({ toolsOk: 3, toolsFailed: 1, filesRead: 2, filesWritten: 1 });
  });

  it("counts security blocks separately", () => {
    const h = health();
    recordToolOutcome(h, "read_file", false, "[SECURITY BLOCKED] Path is not within scope");
    expect(h).toMatchObject({ toolsFailed: 1, blocked: 1, filesRead: 0 });
  });

  it("requires file evidence only for file-oriented tasks", () => {
    expect(requiresFileEvidence("прочитай README и перескажи")).toBe(true);
    expect(requiresFileEvidence("проанализируй структуру проекта")).toBe(true);
    expect(requiresFileEvidence("read src/app.ts and summarize")).toBe(true);
    expect(requiresFileEvidence("Обнови 3 описания задач через API и проверь")).toBe(false);
    expect(requiresFileEvidence("create a new configuration")).toBe(false);
  });

  it("accepts API-only work but rejects an empty run", () => {
    const apiOnly: RunHealth = { ...EMPTY_HEALTH, toolsOk: 3 };
    expect(emptyRunFailure("Обнови 3 описания через API и проверь", apiOnly)).toBeUndefined();

    const empty: RunHealth = { ...EMPTY_HEALTH };
    expect(emptyRunFailure("обнови описания", empty)).toBeTruthy();
  });

  it("renders one health line for the parent model", () => {
    const h: RunHealth = {
      toolsOk: 2,
      toolsFailed: 1,
      filesRead: 1,
      filesWritten: 0,
      blocked: 0,
    };
    const line = healthLine(h);
    expect(line).toContain("tools 2 ok / 1 failed");
    expect(line).toContain("files read 1");
    expect(line).toContain("blocked 0");
  });
});
