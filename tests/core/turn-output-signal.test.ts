import { describe, it, expect } from "vitest";
import { reportEmptyFinalize } from "../../src/core/agent/turn-output";
import type { Diagnostic } from "../../src/output/types";

/**
 * W6 (INV-15): пустой форс-финал (модель не вернула ни слова) раньше
 * никак не отмечался — ход выглядел как «ассистент промолчал».
 * Теперь — запись `error` с операцией `turn.finalize_without_tools`.
 */
describe("reportEmptyFinalize: пустой форс-финал оставляет error", () => {
  it("пишет error с операцией и причиной", () => {
    const errors: Diagnostic[] = [];
    reportEmptyFinalize({ logError: (d) => errors.push(d) }, "soft_tool_budget");

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatchObject({
      source: "core",
      operation: "turn.finalize_without_tools",
      kind: "failed",
      recoverable: true,
    });
    expect(errors[0].cause).toContain("soft_tool_budget");
  });

  it("не падает и не пишет, когда стока нет (fail-open)", () => {
    expect(() => reportEmptyFinalize(undefined, undefined)).not.toThrow();
  });
});
