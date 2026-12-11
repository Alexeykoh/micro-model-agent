/**
 * Аудит ядра 2026-12-11 (High, вторая половина): `repeated_call` снимается,
 * когда повтор больше не наблюдается. Без этого модель продолжает читать
 * «ответь сейчас» после смены подхода.
 */
import { describe, it, expect } from "bun:test";
import { ContextManager } from "../../src/core/context/manager";
import { syncRepeatedCallDirective } from "../../src/core/agent/repeated-call-directive";

function makeContext(): ContextManager {
  const cm = new ContextManager(32768);
  cm.addMessage({ role: "system", content: "sys" });
  return cm;
}

function texts(cm: ContextManager): string {
  return cm
    .getActiveHistory()
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .join("\n");
}

describe("syncRepeatedCallDirective", () => {
  it("sets the directive on repeat and clears it when the repeat stops", () => {
    const cm = makeContext();
    syncRepeatedCallDirective(cm, true);
    expect(cm.standingDirectives.has("repeated_call")).toBe(true);
    expect(texts(cm)).toContain("same tool with identical arguments");

    syncRepeatedCallDirective(cm, false);
    expect(cm.standingDirectives.has("repeated_call")).toBe(false);
    expect(texts(cm)).not.toContain("same tool with identical arguments");
  });
});
