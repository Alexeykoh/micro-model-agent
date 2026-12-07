// H05: цель — поставщик улики, не вердикт. fail-open оставляет
// goal_verifier_degraded и не закрывает цель словом модели (INV-22).
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";
import { collectGoalEvidence } from "../../src/modules/execution/goal-verifier";
import { GoalStore, type Goal } from "../../src/modules/execution/goal-store";
import { withGoalEvidence } from "../../src/modules/execution/goal-audit";
import type { FinalAuditResult } from "../../src/modules/execution/final-audit";

const goal: Goal = {
  id: "g1",
  text: "do the work",
  criteria: ["file exists", "tests pass"],
  createdAt: "2026-12-07T00:00:00.000Z",
};

const audit: FinalAuditResult = {
  passed: true,
  done: 2,
  total: 2,
  pendingSteps: [],
  missingFiles: [],
  summary: "all steps done",
};

describe("collectGoalEvidence", () => {
  it("splits criteria by external facts", () => {
    const ev = collectGoalEvidence(goal, (c) => c === "file exists");
    expect(ev.passed).toEqual(["file exists"]);
    expect(ev.pending).toEqual(["tests pass"]);
    expect(ev.degraded).toBeUndefined();
  });

  it("fail-open: broken source reports goal_verifier_degraded and keeps criteria pending", () => {
    const seen: Array<[string, string]> = [];
    const ev = collectGoalEvidence(
      goal,
      () => {
        throw new Error("verifier down");
      },
      (kind, cause) => seen.push([kind, cause]),
    );
    expect(seen[0][0]).toBe("goal_verifier_degraded");
    expect(seen[0][1]).toContain("verifier down");
    expect(ev.pending).toEqual(goal.criteria);
    expect(ev.degraded).toContain("verifier down");
  });

  it("no goal — no evidence", () => {
    expect(collectGoalEvidence(null, () => true)).toEqual({ passed: [], pending: [] });
  });
});

describe("withGoalEvidence", () => {
  it("adds pending criteria to audit without inventing a verdict", () => {
    const ev = collectGoalEvidence(goal, () => false);
    const result = withGoalEvidence(audit, ev);
    expect(result.pendingSteps).toEqual(["goal: file exists", "goal: tests pass"]);
    expect(result.passed).toBe(false);
    expect(result.summary).toContain("goal: file exists");
    expect(result.goalEvidence).toEqual(ev);
  });

  it("keeps the audit result untouched when no evidence", () => {
    expect(withGoalEvidence(audit, undefined)).toBe(audit);
  });
});

describe("GoalStore", () => {
  let dir: string;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("persists a goal per session and clears it", () => {
    dir = mkdtempSync(join(tmpdir(), "mma-goal-"));
    const store = new GoalStore(dir);
    store.save("ses_1", goal);
    expect(store.load("ses_1")?.text).toBe("do the work");
    store.clear("ses_1");
    expect(store.load("ses_1")).toBeNull();
  });

  it("rejects an unsafe session id", () => {
    dir = mkdtempSync(join(tmpdir(), "mma-goal-"));
    const store = new GoalStore(dir);
    expect(() => store.save("../escape", goal)).toThrow("invalid session id");
  });
});
