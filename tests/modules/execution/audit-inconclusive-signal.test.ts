/**
 * INV-15: сбой инфраструктуры тестов (`runTests` бросил) раньше давал `null` —
 * то же, что «тестов в проекте нет». Аудит обязан сказать `inconclusive: …`,
 * иначе непрогнанные тесты выглядят как проверенные.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as auditRunners from "../../../src/modules/execution/audit-runners";
import { clearTestRunCache } from "../../../src/modules/execution/audit-test-cache";
import { resolveTestRun, testRunNote } from "../../../src/modules/execution/audit-test-run";

const roots: string[] = [];
afterEach(() => {
  while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true });
  vi.restoreAllMocks();
  clearTestRunCache();
});

describe("audit test-run inconclusive signal", () => {
  it("turns a runner crash into an inconclusive note, not a silent null", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-audit-inconclusive-"));
    roots.push(dir);
    // Манифест делает каталог проектом (иначе resolveTestProject → null).
    writeFileSync(join(dir, "package.json"), JSON.stringify({ scripts: { test: "bun test" } }));
    mkdirSync(join(dir, "test"), { recursive: true });
    writeFileSync(join(dir, "test", "ok.test.ts"), "// ok\n");
    vi.spyOn(auditRunners, "runTests").mockRejectedValue(new Error("spawn EACCES"));

    const run = await resolveTestRun(dir, { mutated: true });

    expect(run).not.toBeNull();
    expect(run!.status).toBe("inconclusive");
    expect(run!.detail).toContain("inconclusive:");
    expect(testRunNote(run)).toContain("inconclusive:");
  });
});
