import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { runFinalAudit, type FinalAuditHost } from "../../../src/modules/execution/final-audit";
import type { TypecheckResult } from "../../../src/modules/execution/audit-runners";

const dirs: string[] = [];
function tempProject(withTsconfig: boolean): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-final-tc-"));
  dirs.push(dir);
  if (withTsconfig) writeFileSync(join(dir, "tsconfig.json"), "{}");
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function host(
  typecheckFailures: Map<string, string>,
  opts: { baseDir?: string; typecheckRunner?: (root: string) => Promise<TypecheckResult> } = {},
): FinalAuditHost {
  return {
    baseDir: opts.baseDir ?? process.cwd(),
    tracker: null,
    completedPlan: null,
    auditor: {} as FinalAuditHost["auditor"],
    store: {} as FinalAuditHost["store"],
    auditSkipsRemaining: 0,
    mutatedThisTurn: true,
    typecheckFailures,
    typecheckRunner: opts.typecheckRunner,
    setAuditSkipsRemaining: () => {},
    flushSessionPlan: () => {},
  };
}

describe("final typecheck gate without a plan", () => {
  it("fails the turn when a written file still has a type error and tsc is unavailable", async () => {
    const r = await runFinalAudit(
      host(new Map([["src/a.ts", "TS2322: bad"]]), { baseDir: tempProject(false) }),
    );
    expect(r?.passed).toBe(false);
    expect(r?.summary).toContain("typecheck failed");
    expect(r?.pendingSteps[0]).toContain("src/a.ts");
  });

  it("does nothing when there are no known type errors", async () => {
    expect(await runFinalAudit(host(new Map()))).toBeNull();
  });

  it("does not fail on a stale map when live project typecheck is clean", async () => {
    const baseDir = tempProject(true);
    let calledWith = "";
    const r = await runFinalAudit(
      host(new Map([["src/main.tsx", "src/main.tsx(1,1): error TS2307: Cannot find './App'"]]), {
        baseDir,
        typecheckRunner: async (root) => {
          calledWith = root;
          return { status: "ok", durationMs: 1 };
        },
      }),
    );
    expect(calledWith).toBe(baseDir);
    expect(r).toBeNull();
  });

  it("reports the live tsc error when the project is actually broken", async () => {
    const baseDir = tempProject(true);
    const r = await runFinalAudit(
      host(new Map([["src/a.ts", "stale error"]]), {
        baseDir,
        typecheckRunner: async () => ({
          status: "error",
          error: "src/a.ts(1,1): error TS2322: Type 'string' is not assignable",
          durationMs: 1,
        }),
      }),
    );
    expect(r?.passed).toBe(false);
    expect(r?.summary).toContain("typecheck failed");
    expect(r?.typecheck?.status).toBe("error");
    expect(r?.typecheck?.error).toContain("TS2322");
    expect(r?.pendingSteps[0]).toContain("src/a.ts");
  });

  it("falls back to the recorded map when live typecheck is inconclusive", async () => {
    const baseDir = tempProject(true);
    const r = await runFinalAudit(
      host(new Map([["src/a.ts", "TS2322: bad"]]), {
        baseDir,
        typecheckRunner: async () => ({
          status: "inconclusive",
          reason: "tsc not found",
          durationMs: 0,
        }),
      }),
    );
    expect(r?.passed).toBe(false);
    expect(r?.summary).toContain("typecheck failed");
  });
});
