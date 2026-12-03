import { describe, it, expect } from "vitest";
import { injectSteered } from "../../src/core/agent/steer-inject";

describe("injectSteered", () => {
  it("logs before adding to context and confirms only after both", async () => {
    const calls: string[] = [];
    const item = { id: "st1", clientId: "c1", sessionId: "s1", text: "Минск", images: [], ts: 1 };
    const port = {
      push: () => "ok" as const, peek: () => [], take: () => [item],
      confirm: (id: string) => calls.push("confirm:" + id),
      release: (id: string) => calls.push("release:" + id), clear: () => {},
    };
    const slog = { logUser: (_text: string, _refs?: unknown[], steer?: { steerId: string }) => {
      calls.push("log:" + (steer?.steerId ?? "none"));
    } };
    const contextManager = {
      addMessage: (_m: { role: "user"; content: string }) => calls.push("context"),
      addPendingImage: (_p: unknown) => calls.push("image"),
    };
    const events: string[] = [];
    const n = await injectSteered({
      port, sessionId: "s1", slog, contextManager,
      emit: (e) => events.push(e.action), onDegraded: (cause) => calls.push("degraded:" + cause),
    });
    expect(n).toBe(1);
    expect(calls).toEqual(["log:st1", "context", "confirm:st1"]);
    expect(events).toEqual(["consume"]);
  });

  it("releases and degrades instead of consuming when the log write fails", async () => {
    const calls: string[] = [];
    const item = { id: "st2", clientId: "c2", sessionId: "s1", text: "Минск", images: [], ts: 1 };
    const port = {
      push: () => "ok" as const, peek: () => [], take: () => [item],
      confirm: () => calls.push("confirm"), release: () => calls.push("release"), clear: () => {},
    };
    const slog = { logUser: () => { throw new Error("disk"); } };
    const contextManager = { addMessage: () => calls.push("context"), addPendingImage: () => {} };
    const events: string[] = [];
    await injectSteered({
      port, sessionId: "s1", slog, contextManager,
      emit: (e) => events.push(e.action), onDegraded: (cause) => calls.push("degraded:" + cause),
    });
    expect(calls).toEqual(["release", "degraded:Error: disk"]);
    expect(events).toEqual([]);
    expect(calls).not.toContain("confirm");
  });
});
