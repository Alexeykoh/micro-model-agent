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
import type { AuditGateDeps, FinalAuditResult } from "../../src/core/agent/audit-gate";
import type { AuditEffects } from "../../src/modules/execution/final-audit";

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

  it("discard не применяет эффекты аудита к плану и skip-бюджету", async () => {
    const t = harness();
    // Имитация старого runFinalAudit: спекулятивный вызов сразу мутирует состояние.
    const plan = {
      steps: [{ id: 1, description: "step", status: "pending" as const }],
    };
    const budget = { skips: 1 };
    const finalAudit = vi.fn(async (): Promise<FinalAuditResult> => {
      plan.steps[0].status = "done";
      budget.skips--;
      return auditPass;
    });
    const effects: AuditEffects = {
      target: "active",
      updates: [{ id: 1, from: { status: "pending" }, status: "done", note: "auto-closed" }],
      skipRemaining: 0,
    };
    const prepare = vi.fn(async () => ({ result: auditPass, effects }));
    const commit = vi.fn((applied: AuditEffects) => {
      for (const u of applied.updates) {
        const step = plan.steps.find((s) => s.id === u.id);
        if (step) step.status = u.status;
      }
      budget.skips = applied.skipRemaining ?? budget.skips;
    });
    const auditGate = new AuditGate(finalAudit, { prepare, commit });
    const criticGate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => concernVerdict,
      onBeforeVerify: () => auditGate.start(),
      buildPack: () => ({ task: "", changedFiles: [], commands: [], toolDigest: "" }),
    });

    const outcome = await runFinalGates(t.host, makeInput(t, criticGate, auditGate));

    expect(outcome.kind).toBe("continue");
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(finalAudit).not.toHaveBeenCalled();
    expect(commit).not.toHaveBeenCalled();
    expect(plan.steps[0].status).toBe("pending");
    expect(budget.skips).toBe(1);
  });

  it("логирует работу аудита отдельно от ожидания после критика", async () => {
    const t = harness();
    let markStarted = (): void => {};
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const prepare = vi.fn(async () => {
      markStarted();
      await new Promise<void>((resolve) => setTimeout(resolve, 50));
      return {
        result: { ...auditPass, testNote: "real test run" },
        effects: { target: null, updates: [] } as AuditEffects,
      };
    });
    const auditGate = new AuditGate(async () => auditPass, {
      prepare,
      commit: vi.fn(),
    });
    const criticGate = new CriticGate({
      enabled: true,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: async () => {
        await Promise.race([
          started,
          new Promise<void>((resolve) => setTimeout(resolve, 300)),
        ]);
        // Критик дольше аудита: к моменту evaluate аудит уже завершён.
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
        return okVerdict;
      },
      onBeforeVerify: () => auditGate.start(),
      buildPack: () => ({ task: "", changedFiles: [], commands: [], toolDigest: "" }),
    });

    await runFinalGates(t.host, makeInput(t, criticGate, auditGate));

    const diag = (
      t.host.logger.diagnostic as ReturnType<typeof vi.fn>
    ).mock.calls.map((c: unknown[]) => String(c[1] ?? ""));
    const timing = diag.find((line) => line.includes("audit timing:"));
    expect(timing).toContain("mode=speculative");
    const work = Number(/work=(\d+)ms/.exec(timing ?? "")?.[1] ?? -1);
    const wait = Number(/wait=(\d+)ms/.exec(timing ?? "")?.[1] ?? -1);
    expect(work).toBeGreaterThanOrEqual(40);
    expect(wait).toBeLessThan(30);
    // В session.jsonl уходит фактическое work-время, а не «critic + аудит».
    const loggedDuration = (t.slog.logAudit as ReturnType<typeof vi.fn>).mock.calls[0]?.[2];
    expect(Math.abs(loggedDuration - work)).toBeLessThanOrEqual(5);
    // gate_timing видит ту же семантику, что и audit.duration / лог (не «0 мс»).
    expect(Math.abs((t.timings.audit ?? -1) - work)).toBeLessThanOrEqual(5);
    expect((t.timings.audit ?? 0)).toBeGreaterThan(wait);
  });

  it("коммитит эффекты и без start(), когда критик выключен", async () => {
    const t = harness();
    const effects: AuditEffects = { target: null, updates: [] };
    const prepare = vi.fn(async () => ({ result: auditPass, effects }));
    const commit = vi.fn();
    const auditGate = new AuditGate(async () => auditPass, { prepare, commit });
    const criticGate = new CriticGate({
      enabled: false,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: vi.fn(),
      buildPack: () => ({ task: "", changedFiles: [], commands: [], toolDigest: "" }),
    });

    const outcome = await runFinalGates(t.host, makeInput(t, criticGate, auditGate));

    expect(outcome.kind).toBe("break");
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith(effects);
  });

  it("после discard следующий аудит коммитит эффекты inline-вызова", async () => {
    const t = harness();
    const effects: AuditEffects = { target: null, updates: [] };
    const prepare = vi.fn(async () => ({ result: auditPass, effects }));
    const commit = vi.fn();
    const auditGate = new AuditGate(async () => auditPass, { prepare, commit });
    auditGate.start();
    auditGate.discard();
    const criticGate = new CriticGate({
      enabled: false,
      maxCalls: 4,
      maxRepairCycles: 1,
      verify: vi.fn(),
      buildPack: () => ({ task: "", changedFiles: [], commands: [], toolDigest: "" }),
    });

    const outcome = await runFinalGates(t.host, makeInput(t, criticGate, auditGate));

    expect(outcome.kind).toBe("break");
    expect(prepare).toHaveBeenCalledTimes(1); // отменённый прогон в очередь не попал
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit).toHaveBeenCalledWith(effects);
  });

  it("discard не даёт двум аудитам гонять тесты одновременно", async () => {
    const t = harness();
    let active = 0;
    let maxActive = 0;
    const prepare = vi.fn(async () => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise<void>((resolve) => setTimeout(resolve, 40));
      active--;
      return {
        result: auditPass,
        effects: { target: null, updates: [] } as AuditEffects,
      };
    });
    const auditGate = new AuditGate(async () => auditPass, { prepare, commit: vi.fn() });
    auditGate.start();
    auditGate.discard();
    auditGate.start();
    await new Promise<void>((resolve) => setTimeout(resolve, 80));

    const verdict = await auditGate.evaluate({
      state: t.state,
      iteration: 1,
      maxIterations: 20,
      logger: t.host.logger,
      contextManager: t.host.contextManager,
      slog: t.slog as AuditGateDeps["slog"],
    } as AuditGateDeps);

    expect(prepare).toHaveBeenCalledTimes(1);
    expect(maxActive).toBe(1);
    expect(verdict?.action).toBe("pass");
  });
});
