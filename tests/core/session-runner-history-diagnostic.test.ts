/**
 * Аудит ядра 2026-12-11 (Medium): load-fail истории раннера не должен быть
 * молчаливым — пустой контекст обязан оставить warn с причиной (INV-15).
 */
import { describe, it, expect } from "bun:test";
import { seedRunnerHistory } from "../../src/core/bootstrap/session-runner-wiring";

describe("seedRunnerHistory", () => {
  it("warns when history load fails instead of seeding an empty context", () => {
    const warns: string[] = [];
    const agent = { setContext: () => {} } as never;
    const sessionManager = {
      getHistory: () => {
        throw new Error("corrupt session log");
      },
    } as never;

    seedRunnerHistory(agent, sessionManager, "ses_abc", {
      warn: (msg: string) => warns.push(msg),
    } as never);

    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("ses_abc");
    expect(warns[0]).toContain("corrupt session log");
  });
});
