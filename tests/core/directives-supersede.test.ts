/**
 * Аудит ядра 2026-12-11 (High): повторная выдача директивы с тем же id —
 * supersede, а не второе сообщение. Для `repeated_call` это копило одинаковые
 * `<system-summary>` в истории.
 */
import { describe, it, expect } from "bun:test";
import { ContextManager } from "../../src/core/context/manager";
import { issueDirective, type DirectiveSink } from "../../src/core/agent/directives";

function makeContext(): ContextManager {
  const cm = new ContextManager(32768);
  cm.addMessage({ role: "system", content: "sys" });
  return cm;
}

function summaries(cm: ContextManager): string[] {
  return cm
    .getActiveHistory()
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .filter((text) => text.startsWith("<system-summary>"));
}

describe("issueDirective supersedes a repeated id", () => {
  it("keeps exactly one message with the latest text", () => {
    const cm = makeContext();
    issueDirective(cm, "repeated_call", "first text");
    issueDirective(cm, "repeated_call", "second text");
    issueDirective(cm, "repeated_call", "third text");

    expect(summaries(cm)).toEqual(["<system-summary>third text</system-summary>"]);
    expect(cm.standingDirectives.get("repeated_call")).toBe("third text");
  });

  it("supersedes the old copy before registering the new text", () => {
    const calls: string[] = [];
    const sink: DirectiveSink = {
      addMessage: (m) => calls.push(`add:${m.content}`),
      setStandingDirective: (_id, text) => calls.push(`set:${text}`),
      supersedeDirective: (id) => calls.push(`supersede:${id}`),
    };
    issueDirective(sink, "repeated_call", "again");
    expect(calls).toEqual([
      "supersede:repeated_call",
      "set:again",
      "add:<system-summary>again</system-summary>",
    ]);
  });

  it("is a no-op when the same text is already standing", () => {
    const cm = makeContext();
    issueDirective(cm, "repeated_call", "same text");
    const before = cm.getActiveHistory().length;
    issueDirective(cm, "repeated_call", "same text");
    expect(cm.getActiveHistory().length).toBe(before);
    expect(summaries(cm)).toEqual(["<system-summary>same text</system-summary>"]);
  });

  it("does not call the sink at all for a duplicate standing directive", () => {
    const calls: string[] = [];
    let standing: string | undefined;
    const sink: DirectiveSink = {
      addMessage: (m) => calls.push(`add:${m.content}`),
      setStandingDirective: (_id, text) => {
        standing = text;
        calls.push(`set:${text}`);
      },
      getStandingDirective: () => standing,
      supersedeDirective: (id) => calls.push(`supersede:${id}`),
    };
    issueDirective(sink, "repeated_call", "once");
    const mark = calls.length;
    issueDirective(sink, "repeated_call", "once");
    expect(calls.length).toBe(mark);
  });
});
