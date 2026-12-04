/**
 * Регресс GYM-RAT: упавшая команда режется head-only, и исключение в хвосте
 * traceback (последние строки) не доходило до модели. Модель повторяла ту же
 * команду 5 раз, видя только «... (19 more lines)».
 */
import { describe, expect, it } from "vitest";
import { decorateCommandOutput } from "../../src/tools/bash-output";
import type { BashSecurityConfig } from "../../src/config/types";
import type { ToolContext } from "../../src/tools/types";

const securityConfig = { logCommands: false } as BashSecurityConfig;

function decorate(output: string, code: number | null): string {
  return decorateCommandOutput({
    ctx: { sessionId: "test" } as ToolContext,
    command: "python check_db.py",
    originalCommand: "python check_db.py",
    code,
    output,
    testRun: null,
    workdir: ".",
    securityConfig,
  });
}

describe("bash failure output keeps the tail", () => {
  it("keeps the last line of a long traceback when the command failed", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `frame ${i + 1}`);
    lines[lines.length - 1] = 'InvalidCatalogNameError: database "gymrat" does not exist';
    const output = decorate(lines.join("\n"), 1);
    expect(output).toContain("frame 1");
    expect(output).toContain("InvalidCatalogNameError");
    expect(output).toContain("lines omitted — error tail follows");
  });

  it("still uses a head-only preview on success", () => {
    const lines = Array.from({ length: 40 }, (_, i) => `line ${i + 1}`);
    const output = decorate(lines.join("\n"), 0);
    expect(output).toContain("line 1");
    expect(output).not.toContain("line 40");
    expect(output).toContain("more lines");
  });
});
