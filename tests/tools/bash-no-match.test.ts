import { describe, expect, it } from "vitest";
import { platform } from "os";
import { classifyNoMatch } from "../../src/tools/bash-no-match";
import { bashTool } from "../../src/tools/bash";

describe("bash no-match classification", () => {
  it("treats an empty findstr/where/grep exit 1 as a normal negative probe", () => {
    expect(classifyNoMatch('findstr /i "launcher" list.txt', 1, "")).toBe(true);
    expect(classifyNoMatch('where /r . "TLauncher"', 1, "")).toBe(true);
    expect(classifyNoMatch('grep -q needle file.txt', 1, "")).toBe(true);
  });

  it("treats cmd/powershell not-found output of dir/reg/Get-ChildItem as no-match", () => {
    expect(
      classifyNoMatch('dir /b "C:\\Program Files\\TLauncher"', 1, "Не удается найти указанный файл."),
    ).toBe(true);
    expect(
      classifyNoMatch(
        'reg query "HKCU\\Software\\TLauncher" /s',
        1,
        "Поиск завершен: найдено совпадений: 0.",
      ),
    ).toBe(true);
    expect(
      classifyNoMatch(
        'powershell -NoProfile -Command "Get-ChildItem C:\\Nope"',
        1,
        "Get-ChildItem : Cannot find path 'C:\\Nope' because it does not exist.",
      ),
    ).toBe(true);
  });

  it("keeps real syntax/command/access errors as failures", () => {
    expect(classifyNoMatch("dir /b file.txt | head -20", 1, "'head' не является внутренней или внешней командой")).toBe(false);
    expect(classifyNoMatch('findstr /i "[" file.txt', 1, "Недопустимый параметр")).toBe(false);
    expect(classifyNoMatch('dir "C:\\Windows\\System32" /s', 1, "Отказано в доступе.")).toBe(false);
  });

  it("does not rewrite successful commands or non-probe failures", () => {
    expect(classifyNoMatch('findstr /i "x" file.txt', 0, "x")).toBe(false);
    expect(classifyNoMatch('bun test tests/nonexistent.test.ts', 1, "error: module not found")).toBe(false);
  });
});

describe("bash tool: no-match probes return success", () => {
  const winOnly = platform() === "win32" ? it : it.skip;
  const ctx = {
    baseDir: process.cwd(),
    config: { security: { enabled: false }, execution: { profile: "local-trusted" } },
    logger: { info: () => {}, error: () => {}, debug: () => {}, warn: () => {} },
  } as any;

  winOnly("findstr with no matches is success with a no-match note", async () => {
    const res = await bashTool.handler(ctx, {
      command: 'findstr /i "__mma_no_such_token_2027__" package.json',
    });
    expect(res.success).toBe(true);
    expect(res.output).toContain("No matches");
  });

  winOnly("dir of a missing path is a probe, not a failed tool", async () => {
    const res = await bashTool.handler(ctx, {
      command: 'dir /b "C:\\__mma_missing_dir_2027__" 2>nul',
    });
    expect(res.success).toBe(true);
    expect(res.output).toContain("No matches");
  });
});
