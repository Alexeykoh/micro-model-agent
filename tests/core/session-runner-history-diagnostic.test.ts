/**
 * Аудит ядра 2026-12-11 (Medium): load-fail истории раннера не должен быть
 * молчаливым — пустой контекст обязан оставить warn с причиной (INV-15).
 */
import { describe, it, expect } from "bun:test";
import {
  seedAgentHistory,
  seedRunnerHistory,
} from "../../src/core/bootstrap/session-runner-wiring";

describe("seedRunnerHistory", () => {
  it("seeds the active session history", () => {
    const seeded: unknown[] = [];
    const agent = { setContext: (messages: unknown) => seeded.push(messages) } as never;
    const sessionManager = {
      getActiveMeta: () => ({ id: "ses_active" }),
      getHistory: (id: string) => (id === "ses_active" ? [{ role: "user", content: "hi" }] : []),
    } as never;

    const n = seedRunnerHistory(agent, sessionManager, "ses_missing", {
      diagnostic: () => {},
      warn: () => {},
    } as never);

    expect(n).toBe(1);
    expect(seeded).toHaveLength(1);
  });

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

describe("seedAgentHistory", () => {
  it("seeds the main agent from the active session", () => {
    const seeded: unknown[] = [];
    const agent = { setContext: (messages: unknown) => seeded.push(messages) } as never;
    const sessionManager = {
      getActiveMeta: () => ({ id: "ses_main" }),
      getHistory: (id: string) => (id === "ses_main" ? [{ role: "user", content: "continue" }] : []),
    } as never;

    expect(seedAgentHistory(agent, sessionManager, { diagnostic: () => {} } as never)).toBe(1);
    expect(seeded).toHaveLength(1);
  });

  it("returns 0 without an active session", () => {
    const agent = { setContext: () => {} } as never;
    const sessionManager = { getActiveMeta: () => null, getHistory: () => [] } as never;
    expect(seedAgentHistory(agent, sessionManager)).toBe(0);
  });
});
