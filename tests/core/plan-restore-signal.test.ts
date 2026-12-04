import { describe, it, expect } from "vitest";
import {
  restoreStartupPlan,
  restoreStartupPlanFrom,
  type ActiveSessionSource,
  type StartupPlanExec,
} from "../../src/core/bootstrap/startup-plan";
import type { Diagnostic } from "../../src/output/types";

function execWith(overrides: Partial<StartupPlanExec>): StartupPlanExec {
  return {
    getStore: () => ({ loadSessionActive: () => null }),
    restorePlan: () => {},
    switchSession: () => {},
    ...overrides,
  };
}

const SESSIONS: ActiveSessionSource = {
  getActive: () => "s1",
  getActiveMeta: () => ({ messageCount: 3 }),
};

/**
 * W6 (INV-15): слот/переключение плана могло упасть молча — старт продолжался
 * «с пустым трекером», неотличимо от «плана нет». Сигнал — `module_degraded`
 * с операцией `plan.restore_startup`, ровно один на сбой.
 */
describe("restoreStartupPlan: отказ восстановления оставляет module_degraded", () => {
  it("пишет сигнал, когда чтение слота сессии бросило", () => {
    const seen: Diagnostic[] = [];
    const exec = execWith({
      getStore: () => {
        throw new Error("slot boom");
      },
    });

    restoreStartupPlanFrom(exec, SESSIONS, (d) => seen.push(d));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      source: "core",
      operation: "plan.restore_startup",
      kind: "degraded",
      cause: "slot boom",
      recoverable: true,
    });
  });

  it("пишет сигнал, когда switchSession бросил", () => {
    const seen: Diagnostic[] = [];
    const exec = execWith({
      switchSession: () => {
        throw new Error("switch boom");
      },
    });

    restoreStartupPlan(exec, { id: "s1", messageCount: 0 }, (d) => seen.push(d));

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ operation: "plan.restore_startup", kind: "degraded" });
    expect(seen[0].cause).toBe("switch boom");
  });

  it("пишет сигнал, когда источник активной сессии недоступен", () => {
    const seen: Diagnostic[] = [];
    const broken: ActiveSessionSource = {
      getActive: () => {
        throw new Error("meta boom");
      },
      getActiveMeta: () => null,
    };

    restoreStartupPlanFrom(execWith({}), broken, (d) => seen.push(d));

    expect(seen).toHaveLength(1);
    expect(seen[0].cause).toBe("meta boom");
  });

  it("не пишет сигнал на штатном восстановлении", () => {
    const seen: Diagnostic[] = [];
    restoreStartupPlanFrom(execWith({}), SESSIONS, (d) => seen.push(d));
    expect(seen).toEqual([]);
  });
});
