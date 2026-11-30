/**
 * S17: дорогие проверки (критик и финальный аудит) перекрываются по времени,
 * но их вердикты применяются строго по порядку: hallucination → critic → audit.
 * Швы: реальные CriticGate/AuditGate с подменёнными `verify`/`finalAudit`
 * (vi.mock в Bun глобален на процесс — здесь он не используется).
 */
import { describe, expect, it, vi } from "vitest";
import type { AgentDeps } from "../../src/core/agent";
import { AuditGate } from "../../src/core/agent/audit-gate";
import type { CriticVerdict } from "../../src/modules/critic/types";
import { CriticGate } from "../../src/core/agent/critic-gate";
import { runFinalGates, type GatesInput } from "../../src/core/agent/loop-gates";
import { createLoopState } from "../../src/core/agent/loop-state";
import type { FinalAuditResult } from "../../src/core/agent/audit-gate";

const okVerdict: CriticVerdict = { status: "ok", summary: "fine", issues: [] };
const concernVerdict: CriticVerdict = {
  status: "concern",
  summary: "gap",
  issues: [{ severity: "concern", claim: "answer", problem: "gap" }],
};
const auditPass: FinalAuditResult = {
  passed: true,
  done: 1,
  total: 1,
  pendingSteps: [],
  missingFiles: [],
  summary: "done",
};

function harness() {
  const state = createLoopState();
  state.iteration = 1;
  const slog = {
    saveAssistantMessage: vi.fn(),
    logAssistant: vi.fn(),
    logCritic: vi.fn(),
    logAudit: vi.fn(),
    logRetract: vi.fn(),
    logDiagnosticEvent: vi.fn(),
  };
  const contextManager = {
    addMessage: vi.fn(),
    getActiveHistory: () => [],
  };
  const host = {
    contextManager,
    logger: { diagnostic: vi.fn() },
    hallucinationDetector: { getConsistencyCheck: () => ({ trackDecision: vi.fn() }) },
    config: { session: { autoSave: false }, ui: {} },
    baseDir: process.cwd(),
    onDiagnostic: vi.fn(),
  } as AgentDeps;
  const timings: Record<string, number | undefined> = {};
  return { state, slog, host, timings };
}

function makeInput(
  t: ReturnType<typeof harness>,
  criticGate: CriticGate,
  auditGate: AuditGate,
): GatesInput {
  return {
    state: t.state,
    textContent: "Ответ готов.",
    reasoningContent: "",
    input: "сделай задачу",
    slog: t.slog as GatesInput["slog"],
    hallucinationGate: { evaluate: async () => ({ action: "accept" }) } as GatesInput["hallucinationGate"],
    criticGate,
    auditGate,
    timings: t.timings,
    isShutdownRequested: () => false,
  };
}

describe("S17: параллельные critic и audit", () => {
  it("аудит стартует, пока критик ждёт ответ, и принимается после критика", async () => {
    const t = harness();
    const events: string[] = [];
    const time: Record<string, number> = {};
    let markAuditStarted = (): void => {};
    const auditStarted = new Promise<void>((resolve) => {
      markAuditStarted = resolve;
    });
    let markCriticDone = (): void => {};
    const criticDone = new Promise<void>((resolve) => {
      markCriticDone = resolve;
    });
    // Страховка от зависания, если проверки идут последовательно.
    const guard = setTimeout(() => markCriticDone(), 1000);

    const finalAudit = vi.fn(async (): Promise<FinalAuditResult> => {
      events.push("audit:start");
      time.auditStart = Date.now();
      markAuditStarted();
      await criticDone;
      await new Promise<void>((resolve) => setTimeout(resolve, 30));
      time.auditEnd = Date.now();
      events.push("audit:done");
      return auditPass;
    });
    const verify = vi.fn(async (): Promise<CriticVerdict> => {
      events.push("critic:start");
      time.criticStart = Date.now();
      const overlapped = await Promise.race([
        auditStarted.then(() => true),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 300)),
      ]);
      if (!overlapped) events.push("audit:not-parallel");
      await new Promise<void>((resolve) => setTimeout(resolve, 30));
      time.criticEnd = Date.now();
      events.push("critic:done");
      markCriticDone();
      return okVerdict;
    });

    const auditGate = new AuditGate(finalAudit);
    // Так же, как в loop-setup: критик поднимает аудит перед своим LLM-вызовом.
    const criticGate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify,
      onBeforeVerify: () => auditGate.start(),
      buildPack: () => ({ task: "", changedFiles: [], commands: [], toolDigest: "" }),
    });
    const outcome = await runFinalGates(t.host, makeInput(t, criticGate, auditGate));
    clearTimeout(guard);

    expect(events).toContain("audit:start");
    expect(events).not.toContain("audit:not-parallel");
    expect(events.indexOf("audit:start")).toBeLessThan(events.indexOf("audit:done"));
    expect(time.auditStart).toBeLessThan(time.criticEnd);
    expect(time.criticStart).toBeLessThan(time.auditEnd);
    expect(finalAudit).toHaveBeenCalledTimes(1);
    expect(outcome.kind).toBe("break");
    expect(t.state.finalAnswerAccepted).toBe(true);
    expect(t.timings.critic).toBeTypeOf("number");
    expect(t.timings.audit).toBeTypeOf("number");
    // Перекрытие: общий интервал короче суммы длительностей двух проверок.
    const span = Math.max(time.auditEnd, time.criticEnd) - Math.min(time.auditStart, time.criticStart);
    const sum = time.criticEnd - time.criticStart + (time.auditEnd - time.auditStart);
    expect(span).toBeLessThan(sum * 0.9);
  });

  it("compute аудита не применяется, когда критик просит переответ", async () => {
    const t = harness();
    const finalAudit = vi.fn(async (): Promise<FinalAuditResult> => ({
      ...auditPass,
      passed: false,
      pendingSteps: ["step 2"],
      summary: "incomplete",
    }));
    const auditGate = new AuditGate(finalAudit);
    const criticGate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => concernVerdict,
      onBeforeVerify: () => auditGate.start(),
      buildPack: () => ({ task: "", changedFiles: [], commands: [], toolDigest: "" }),
    });

    const outcome = await runFinalGates(t.host, makeInput(t, criticGate, auditGate));

    // Решение критика применяется раньше аудита: аудит не должен ни отклонить
    // ответ, ни списать попытку, ни оставить спекулятивный результат на следующий ход.
    expect(outcome.kind).toBe("continue");
    expect(t.state.auditRetries).toBe(0);
    expect(t.slog.logAudit).not.toHaveBeenCalled();
  });
});
