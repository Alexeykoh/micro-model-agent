import { describe, it, expect, vi } from "vitest";
import { CriticGate, normalizedSignature } from "../src/core/agent/critic-gate";
import { gatherTurnToolEvents } from "../src/core/agent/critic-events";
import { createLoopState } from "../src/core/agent/loop-state";
import { wrapUntrusted } from "../src/tools/web-content";

function deps(overrides: Partial<any> = {}) {
  const state = createLoopState();
  state.mutationsSinceCritic = 3;
  return {
    state,
    iteration: 5,
    logger: { warn: vi.fn(), info: vi.fn(), diagnostic: vi.fn() } as any,
    contextManager: { addMessage: vi.fn() } as any,
    slog: { logCritic: vi.fn(), logDiagnosticEvent: vi.fn() } as any,
    task: "do it",
    beforeFinish: true,
    toolEvents: [{ tool: "write_file", args: { path: "a" }, ok: true }],
    ...overrides,
  };
}

const okVerdict = { status: "ok" as const, summary: "", issues: [] };
const concern = {
  status: "concern" as const,
  summary: "gap",
  issues: [{ severity: "concern" as const, claim: "c", problem: "p" }],
};
const critical = {
  status: "critical" as const,
  summary: "broken",
  issues: [{ severity: "critical" as const, claim: "c", problem: "p", evidence: "test fixture" }],
};

describe("CriticGate", () => {
  it("skips when disabled or no mutations", async () => {
    const verify = vi.fn();
    const gate = new CriticGate({
      enabled: false,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify,
      buildPack: (d: any) => d,
    });
    expect(await gate.evaluate(deps())).toBe("pass");
    expect(verify).not.toHaveBeenCalled();
  });

  it("skips chat-only runs without spending the critic budget", async () => {
    const verify = vi.fn(async () => concern);
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify,
      buildPack: (d: any) => d,
    });
    const d = deps({ toolEvents: [] });
    expect(await gate.evaluate(d)).toBe("pass");
    expect(verify).not.toHaveBeenCalled();
    expect(d.state.criticCalls).toBe(0);
    expect(d.slog.logCritic).not.toHaveBeenCalledWith("critic_check", expect.anything());
  });

  it("returns pass on ok verdict", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => okVerdict,
      buildPack: (d: any) => d,
    });
    expect(await gate.evaluate(deps())).toBe("pass");
  });

  it("logs a degraded verdict record when the critic returns nothing", async () => {
    // Fail-open, но «critic_check» без следа о вердикте читается как pass.
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => null,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("pass");
    const verdictCall = d.slog.logCritic.mock.calls.find((c: any[]) => c[0] === "critic_verdict");
    expect(verdictCall).toBeDefined();
    expect(verdictCall?.[1]).toMatchObject({ degraded: true, status: "none" });
    expect(d.slog.logDiagnosticEvent).toHaveBeenCalledWith(
      "critic_error",
      expect.objectContaining({
        source: "core",
        operation: "critic.verify",
        kind: "degraded",
        recoverable: true,
      }),
    );
    expect(d.contextManager.addMessage).not.toHaveBeenCalled();
  });

  it("does not log a degraded record for a real ok verdict", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => okVerdict,
      buildPack: (d: any) => d,
    });
    const d = deps();
    await gate.evaluate(d);
    const verdictCall = d.slog.logCritic.mock.calls.find((c: any[]) => c[0] === "critic_verdict");
    expect(verdictCall).toBeUndefined();
  });

  it("injects advice and demands a new answer on concern", async () => {
    // Раньше совет инжектился в уже завершающийся ход: модель его не видела,
    // и вердикт оставался без последствий (INV-C6).
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => concern,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("retry");
    expect(d.contextManager.addMessage).toHaveBeenCalledTimes(1);
    expect(d.state.criticRepairCycles).toBe(0);
  });

  it("forced final accepts a concern without retry/retract (tools are already off)", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => concern,
      buildPack: (d: any) => d,
    });
    const d = deps({ forcedFinal: true });
    expect(await gate.evaluate(d)).toBe("pass");
    expect(d.contextManager.addMessage).not.toHaveBeenCalled();
  });

  it("nudges to act once on critical without new evidence, then passes", async () => {
    const second = {
      status: "critical" as const,
      summary: "still broken",
      issues: [{ severity: "critical" as const, claim: "different fresh claim", problem: "p", evidence: "test fixture" }],
    };
    const verify = vi.fn(async () => critical);
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("retry");
    // Ремонт израсходован, новых тулов нет: второй проверки не платим —
    // один раз требуем действия (ses_mvzp8cuk: 19 с на тот же вердикт).
    verify.mockResolvedValue(second);
    expect(await gate.evaluate(d)).toBe("retry");
    expect(verify).toHaveBeenCalledTimes(1);
    expect(d.state.criticRepairCycles).toBe(1);
    const names = d.slog.logCritic.mock.calls.map((c: any[]) => c[0]);
    expect(names.filter((n: string) => n === "critic_escalation")).toHaveLength(2);
    // Бюджет «действуй» исчерпан — ответ принимается.
    expect(await gate.evaluate(d)).toBe("pass");
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it("does not spend the repair budget on a near-identical repeat", async () => {
    const first = {
      status: "critical" as const,
      summary: "broken!",
      issues: [{ severity: "critical" as const, claim: "Missing file.", problem: "p", evidence: "test fixture" }],
    };
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => first,
      buildPack: (d: any) => d,
    });
    // Ручной набор: жалоба уже видена (другой кейс), бюджет цел.
    const d = deps();
    d.state.seenCriticIssues.add(
      normalizedSignature({ severity: "critical", claim: "Missing file!", problem: "p" }),
    );
    // Повтор не ремонтирует (бюджет ремонта не тратится) — но и не тонет:
    // модель получает совет «смени подход».
    expect(await gate.evaluate(d)).toBe("retry");
    expect(d.state.criticRepairCycles).toBe(0);
  });

  it("repairs on critical, bounded by maxRepairCycles", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => critical,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("retry");
    // Ремонт потрачен: следующая такая же жалоба — это повтор (совет «смени
    // подход»), а не второй ремонт.
    expect(await gate.evaluate(d)).toBe("retry");
    expect(d.state.criticRepairCycles).toBe(1);
  });

  it("emits retract on repair so clients drop the streamed draft", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => critical,
      buildPack: (d: any) => d,
    });
    const onMeta = vi.fn();
    const d = deps({ onMeta });
    expect(await gate.evaluate(d)).toBe("retry");
    expect(onMeta).toHaveBeenCalledWith(
      expect.any(String),
      "retract",
      expect.objectContaining({ source: "critic", iteration: expect.any(Number) }),
    );
  });

  it("diagnoses fail-open verify errors instead of a silent lone critic_check", async () => {
    const verify = vi.fn(async () => {
      throw new Error("boom");
    });
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("pass");
    expect(d.logger.diagnostic).toHaveBeenCalledWith("warn", expect.stringContaining("fail-open"));
    expect(d.slog.logDiagnosticEvent).toHaveBeenCalledWith(
      "critic_error",
      expect.objectContaining({ kind: "degraded", cause: "boom" }),
    );
  });

  it("dedupes identical issues (second identical verdict adds nothing)", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => concern,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("retry");
    const added = (d.contextManager.addMessage as any).mock.calls.length;
    // Повтор: бюджет советов исчерпан → pass, и мёртвой инъекции нет.
    expect(await gate.evaluate(d)).toBe("pass");
    expect((d.contextManager.addMessage as any).mock.calls.length).toBe(added);
  });

  it("stops after maxCalls", async () => {
    const verify = vi.fn(async () => concern);
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 1,
      maxRepairCycles: 1,
      verify,
      buildPack: (d: any) => d,
    });
    const d = deps();
    await gate.evaluate(d);
    expect(await gate.evaluate(d)).toBe("pass");
  });

  it("logs critic_check whenever a check actually runs", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => okVerdict,
      buildPack: (d: any) => d,
    });
    const d = deps();
    await gate.evaluate(d);
    expect(d.slog.logCritic).toHaveBeenCalledWith(
      "critic_check",
      expect.objectContaining({ beforeFinish: true, mutations: 3 }),
    );
    // Субъект проверки виден в Trace: без сводки строка `critic_check` пуста.
    expect(d.slog.logCritic).toHaveBeenCalledWith(
      "critic_check",
      expect.objectContaining({ summary: expect.stringContaining("write_file") }),
    );
  });

  it("logs one critic_verdict entry per non-ok verdict and keeps it out of the chat", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => critical,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("retry");
    const names = d.slog.logCritic.mock.calls.map((c: any[]) => c[0]);
    expect(names).toEqual(["critic_check", "critic_verdict", "critic_escalation"]);
    expect(d.slog.logCritic).toHaveBeenCalledWith(
      "critic_verdict",
      expect.objectContaining({ status: "critical", issueCount: 1, summary: "broken" }),
    );
    expect(d.logger.diagnostic).toHaveBeenCalledWith(
      "info",
      expect.stringContaining("Critic critical: broken"),
    );
  });

  it("does not log a verdict (or diagnostic line) for ok verdicts", async () => {
    const gate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => okVerdict,
      buildPack: (d: any) => d,
    });
    const d = deps();
    expect(await gate.evaluate(d)).toBe("pass");
    const names = d.slog.logCritic.mock.calls.map((c: any[]) => c[0]);
    expect(names).toEqual(["critic_check"]);
    expect(d.logger.diagnostic).not.toHaveBeenCalled();
  });
});

describe("gatherTurnToolEvents", () => {
  it("passes arguments and output through (production pack is not blind)", () => {
    const events = gatherTurnToolEvents({
      getActiveHistory: () => [
        { role: "user", content: "do it" },
        { role: "assistant", content: "" },
        {
          role: "tool",
          name: "write_file",
          content: "Written result.txt",
          success: true,
          arguments: { path: "result.txt", content: "HELLO" },
        },
        {
          role: "tool",
          name: "bash",
          content: "1 fail",
          success: false,
          arguments: { command: "bun test" },
        },
      ],
    } as any);
    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({
      tool: "write_file",
      args: { path: "result.txt", content: "HELLO" },
      ok: true,
      output: "Written result.txt",
    });
    expect(events[1]).toEqual({
      tool: "bash",
      args: { command: "bun test" },
      ok: false,
      output: "1 fail",
    });
  });

  it("evidence критика не начинается с осиротевшего закрывающего тега", () => {
    const content = wrapUntrusted("https://example.com/long/path", "payload ".repeat(500));
    const events = gatherTurnToolEvents({
      getActiveHistory: () => [{ role: "tool", name: "web_fetch", content, success: true }],
    } as any);
    const output = events[0].output ?? "";
    expect(output.startsWith("<untrusted-web-content source=")).toBe(true);
    expect(output).toMatch(/<\/untrusted-web-content>$/);
    expect(output.length).toBeLessThanOrEqual(600);
  });

  it("skips non-tool messages and non-string content", () => {
    const events = gatherTurnToolEvents({
      getActiveHistory: () => [
        { role: "assistant", content: "thinking" },
        { role: "tool", content: "orphan without name", success: true },
        { role: "tool", name: "read_file", content: [{ type: "text" }], success: true },
      ],
    } as any);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({ tool: "read_file", args: undefined, ok: true, output: undefined });
  });

  it("sees only tool events since the run marker (no leak from previous questions)", () => {
    const history = [
      { role: "user", content: "какая погода в минске?", seq: 0 },
      {
        role: "tool",
        name: "web_search",
        content: "sunny",
        success: true,
        arguments: { query: "погода" },
        seq: 1,
      },
      { role: "assistant", content: "Погода хорошая", seq: 2 },
      { role: "user", content: "покажи пример кода react", seq: 3 },
      { role: "assistant", content: "```tsx const a = 1 ```", seq: 4 },
    ];
    const events = gatherTurnToolEvents({ getActiveHistory: () => history } as any, 3);
    expect(events).toHaveLength(0);
  });

  it("keeps current-run tool events after the marker", () => {
    const history = [
      { role: "tool", name: "web_search", content: "old", success: true, seq: 0 },
      {
        role: "tool",
        name: "write_file",
        content: "ok",
        success: true,
        arguments: { path: "a.ts" },
        seq: 5,
      },
    ];
    const events = gatherTurnToolEvents({ getActiveHistory: () => history } as any, 1);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual({
      tool: "write_file",
      args: { path: "a.ts" },
      ok: true,
      output: "ok",
    });
  });

  it("marker beyond all seqs yields empty; non-positive marker yields all", () => {
    const history = [{ role: "tool", name: "read_file", content: "x", success: true, seq: 0 }];
    expect(gatherTurnToolEvents({ getActiveHistory: () => history } as any, 99)).toHaveLength(0);
    expect(gatherTurnToolEvents({ getActiveHistory: () => history } as any, -5)).toHaveLength(1);
  });
});
