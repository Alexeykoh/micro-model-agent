/**
 * Аудит ядра 2026-12-11 (Medium): синглтон playbook не должен терять поздний
 * `onDiagnostic`. Первый вызывающий мог прийти без логгера; последующий
 * bootstrap-вызов обязан вернуть канал диагностики (INV-15).
 */
import { describe, it, expect, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getPlaybook, resetPlaybookRegistry } from "../../src/core/context/playbook";

let dir: string | undefined;

afterEach(() => {
  resetPlaybookRegistry();
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

describe("getPlaybook diagnostics", () => {
  it("routes diagnostics to a callback registered after the singleton was created", () => {
    dir = mkdtempSync(join(tmpdir(), "playbook-diag-"));
    const file = join(dir, "playbook.json");
    writeFileSync(file, "{ not valid json", "utf-8");

    const early: string[] = [];
    const late: string[] = [];
    const first = getPlaybook(file, (cause) => early.push(cause));
    const second = getPlaybook(file, (cause) => late.push(cause));

    expect(second).toBe(first);
    second.list(); // triggers lazy load of the broken file

    expect(late.join("\n")).toContain("unreadable file");
    expect(early).toHaveLength(0);
  });
});
