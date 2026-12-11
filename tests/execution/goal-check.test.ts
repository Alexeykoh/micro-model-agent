// H05 волна 3: улика о цели строится по реальным фактам на диске, а не по
// слову модели. Свободный критерий остаётся pending (INV-22).
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { checkGoalCriterion } from "../../src/modules/execution/goal-check";
import { collectGoalEvidence } from "../../src/modules/execution/goal-verifier";

describe("checkGoalCriterion", () => {
  let dir: string;
  let outside: string;

  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    if (outside) rmSync(outside, { recursive: true, force: true });
  });

  function fixture(): string {
    dir = mkdtempSync(join(tmpdir(), "mma-goal-check-"));
    mkdirSync(join(dir, "src"), { recursive: true });
    writeFileSync(join(dir, "src", "app.ts"), "export const ready = true;\n", "utf-8");
    return dir;
  }

  it("file-exists: подтверждается существующим файлом", () => {
    const base = fixture();
    expect(checkGoalCriterion(base, "file-exists:src/app.ts")).toBe(true);
    expect(checkGoalCriterion(base, "file-exists:src/missing.ts")).toBe(false);
  });

  it("substring-in-file: подтверждается содержимым файла", () => {
    const base = fixture();
    expect(checkGoalCriterion(base, "substring-in-file:src/app.ts:ready")).toBe(true);
    expect(checkGoalCriterion(base, "substring-in-file:src/app.ts:absent")).toBe(false);
  });

  it("свободный и неизвестный критерий не считается выполненным", () => {
    const base = fixture();
    expect(checkGoalCriterion(base, "готово")).toBe(false);
    expect(checkGoalCriterion(base, "command-exit-0:echo ok")).toBe(false);
  });

  it("путь за пределами baseDir не подтверждает критерий", () => {
    const base = fixture();
    outside = mkdtempSync(join(tmpdir(), "mma-goal-outside-"));
    writeFileSync(join(outside, "secret.txt"), "ready", "utf-8");
    const rel = join("..", outside.split(/[\\/]/).pop() ?? "", "secret.txt");
    expect(checkGoalCriterion(base, `file-exists:${rel}`)).toBe(false);
    expect(checkGoalCriterion(base, `substring-in-file:${rel}:ready`)).toBe(false);
  });

  it("улика из цели: машиночитаемый критерий проходит, свободный висит", () => {
    const base = fixture();
    const evidence = collectGoalEvidence(
      {
        id: "g1",
        text: "ship it",
        criteria: ["file-exists:src/app.ts", "готово"],
        createdAt: "2026-12-07T00:00:00.000Z",
      },
      (c) => checkGoalCriterion(base, c),
    );
    expect(evidence.passed).toEqual(["file-exists:src/app.ts"]);
    expect(evidence.pending).toEqual(["готово"]);
  });
});
