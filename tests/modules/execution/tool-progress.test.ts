/**
 * Ложный успех bash-обёртки: `python -c "...subprocess..."` печатает `code: 2`,
 * но выходит 0. Харнесс не должен считать такой вызов прогрессом, иначе
 * recordToolSuccess сбрасывает счётчики застревания (сессия GYM-RAT).
 */
import { describe, expect, it } from "vitest";
import {
  hasEmbeddedExitFailure,
  isBashNonProgress,
} from "../../../src/modules/execution/tool-progress";

describe("bash progress classification", () => {
  it("detects an embedded non-zero exit code", () => {
    expect(hasEmbeddedExitFailure("stdout: ''\nstderr: ''\ncode: 2")).toBe(true);
    expect(hasEmbeddedExitFailure("exit code: 1")).toBe(true);
    expect(hasEmbeddedExitFailure("returncode=127")).toBe(true);
    expect(hasEmbeddedExitFailure("[exit code 3]")).toBe(true);
  });

  it("does not treat a zero code or arbitrary text as failure", () => {
    expect(hasEmbeddedExitFailure("stdout: 'ok'\ncode: 0")).toBe(false);
    expect(hasEmbeddedExitFailure('{"code": 0}')).toBe(false);
    expect(hasEmbeddedExitFailure("42 tests passed")).toBe(false);
  });

  it("empty output is not progress", () => {
    expect(isBashNonProgress("")).toBe(true);
    expect(isBashNonProgress("  \n\t ")).toBe(true);
    expect(isBashNonProgress("code: 0")).toBe(false);
    expect(isBashNonProgress("tables: [users, sets]")).toBe(false);
  });
});
