import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  aggregateSeries,
  evaluateThresholds,
  normalizeRun,
  type NormalizedRun,
  type ReliabilityThresholds,
  type SeriesSummary,
} from "../src/modules/evals/reliability";
import {
  buildPlan,
  missingRun,
  parseArgs,
  renderSummaryMd,
  runSeries,
} from "../scripts/reliability-eval";

const BENCH_DIR = fileURLToPath(new URL("../bench/landing-bench/results/2026-12-21", import.meta.url));

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function baseMmaRun(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    runId: "p1-mma",
    harness: "mma",
    promptId: "p1",
    exitCode: 0,
    timedOut: false,
    durationMs: 1000,
    metrics: {
      llmRequests: 10,
      tokens: { prompt: 100, completion: 50, total: 150, cached: 50 },
      toolCalls: 5,
      visibleTextWords: 20,
      finalText: "final answer",
    },
    scan: { fileCount: 2, loc: 30, sourceFileCount: 1, hasReact: true },
    build: { attempted: true, buildStatus: 0 },
    ...overrides,
  };
}

const GOOD_THRESHOLDS: ReliabilityThresholds = {
  minRuns: 1,
  successRate: 1,
  requireExitZero: true,
  requireBuildOk: true,
  requireMinFinalAnswer: true,
  maxP95WallMin: 15,
  maxMedianTokens: 10_000,
  minCacheHitRate: 0.5,
  maxP95ToolCalls: 100,
  maxVisibleWords: 1000,
};

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("reliability normalizeRun", () => {
  it("normalizes a synthetic mma run (tokens/cache/build/scan)", () => {
    const run = normalizeRun(baseMmaRun());
    expect(run.success).toBe(true);
    expect(run.wallMs).toBe(1000);
    expect(run.llmRequests).toBe(10);
    expect(run.tokens).toEqual({ prompt: 100, completion: 50, total: 150, cached: 50 });
    expect(run.cacheHitRate).toBe(0.5);
    expect(run.toolCalls).toBe(5);
    expect(run.visibleTextWords).toBe(20);
    expect(run.hasFinalAnswer).toBe(true);
    expect(run.buildOk).toBe(true);
    expect(run.scan).toEqual({ fileCount: 2, loc: 30, sourceFileCount: 1, hasReact: true });
    expect(run.error).toBeUndefined();
  });

  it("normalizes a synthetic opencode run with nested cache tokens", () => {
    const run = normalizeRun({
      runId: "p2-opencode",
      harness: "opencode",
      promptId: "p2",
      exitCode: 0,
      timedOut: false,
      durationMs: 2000,
      metrics: {
        llmRequestCount: 3,
        tokens: { input: 100, output: 50, reasoning: 10, cache: { read: 300, write: 20 } },
        toolCalls: 4,
        visibleTextWords: 12,
        finalText: " done ",
      },
      scan: { fileCount: 2, loc: 30, sourceFileCount: 1, hasReact: true },
      build: { attempted: false },
    });
    expect(run.llmRequests).toBe(3);
    expect(run.tokens).toEqual({ prompt: 420, completion: 60, total: 150, cached: 300 });
    expect(run.cacheHitRate).toBeCloseTo(300 / 400, 10);
    expect(run.buildOk).toBeNull();
    expect(run.success).toBe(true);
  });

  it("normalizes flat summary.json entries and flat opencode cache fields", () => {
    const summary = readJson(join(BENCH_DIR, "summary.json")) as Array<Record<string, unknown>>;
    const mma = normalizeRun(summary[0]);
    expect(mma.runId).toBe("p1-mma");
    expect(mma.wallMs).toBe(696094);
    expect(mma.cacheHitRate).toBeCloseTo(3583330 / 4030157, 10);
    expect(mma.scan?.fileCount).toBe(36);
    expect(mma.buildOk).toBe(true);

    const flat = normalizeRun({
      runId: "x-opencode",
      harness: "opencode",
      promptId: "x",
      exitCode: 0,
      timedOut: false,
      wallMs: 500,
      metrics: { llmRequestCount: 2, tokens: { input: 10, output: 2, cacheRead: 30 } },
    });
    expect(flat.llmRequests).toBe(2);
    expect(flat.cacheHitRate).toBeCloseTo(30 / 40, 10);
    expect(flat.tokens).toEqual({ prompt: 40, completion: 2, total: 12, cached: 30 });
  });

  it("reads real bench snapshots (mma and opencode)", () => {
    const mma = normalizeRun(readJson(join(BENCH_DIR, "p1-mma.json")));
    expect(mma.success).toBe(false);
    expect(mma.exitCode).toBe(1);
    expect(mma.timedOut).toBe(false);
    expect(mma.llmRequests).toBe(83);
    expect(mma.tokens?.prompt).toBe(4030157);
    expect(mma.tokens?.cached).toBe(3583330);
    expect(mma.cacheHitRate).toBeCloseTo(3583330 / 4030157, 10);
    expect(mma.toolCalls).toBe(106);
    expect(mma.visibleTextWords).toBe(824);
    expect(mma.hasFinalAnswer).toBe(true);
    expect(mma.buildOk).toBe(true);

    const oc = normalizeRun(readJson(join(BENCH_DIR, "p1-opencode.json")));
    expect(oc.success).toBe(false);
    expect(oc.timedOut).toBe(true);
    expect(oc.llmRequests).toBe(69);
    expect(oc.tokens?.total).toBe(223890);
    expect(oc.cacheHitRate).toBeCloseTo(5821654 / (146162 + 5821654), 10);
    expect(oc.toolCalls).toBe(122);
    expect(oc.hasFinalAnswer).toBe(false);
    expect(oc.buildOk).toBe(true);
  });

  it("marks timeout as failure even when exitCode is 0 (INV-R2)", () => {
    const run = normalizeRun(baseMmaRun({ exitCode: 0, timedOut: true }));
    expect(run.success).toBe(false);
    expect(run.timedOut).toBe(true);
  });

  it("returns null cache hit rate when there is no cache data (INV-R3)", () => {
    const noPrompt = normalizeRun(
      baseMmaRun({
        metrics: {
          tokens: { prompt: 0, completion: 0, total: 0, cached: 0 },
          finalText: "",
        },
      }),
    );
    expect(noPrompt.cacheHitRate).toBeNull();
    expect(noPrompt.hasFinalAnswer).toBe(false);

    const zeroHit = normalizeRun(
      baseMmaRun({ metrics: { tokens: { prompt: 100, completion: 5, cached: 0 } } }),
    );
    expect(zeroHit.cacheHitRate).toBe(0);
    expect(zeroHit.tokens?.total).toBe(105);

    const ocNoCache = normalizeRun({
      harness: "opencode",
      promptId: "p1",
      exitCode: 0,
      metrics: { tokens: { input: 10, output: 2 } },
    });
    expect(ocNoCache.cacheHitRate).toBeNull();
    expect(ocNoCache.tokens).toEqual({ prompt: 10, completion: 2, total: 12, cached: null });

    const emptyTokens = normalizeRun(
      baseMmaRun({ metrics: { tokens: {}, llmRequests: undefined }, build: { attempted: true, buildStatus: 1 } }),
    );
    expect(emptyTokens.tokens).toBeNull();
    expect(emptyTokens.cacheHitRate).toBeNull();
    expect(emptyTokens.buildOk).toBe(false);

    const noMetrics = normalizeRun({
      exitCode: null,
      timedOut: false,
      metrics: { tokens: "bad" },
      scan: null,
      error: "boom",
    });
    expect(noMetrics.runId).toBe("unknown-unknown");
    expect(noMetrics.harness).toBe("unknown");
    expect(noMetrics.promptId).toBe("unknown");
    expect(noMetrics.tokens).toBeNull();
    expect(noMetrics.buildOk).toBeNull();
    expect(noMetrics.scan).toBeNull();
    expect(noMetrics.error).toBe("boom");
    expect(noMetrics.success).toBe(false);

    expect(normalizeRun(null).success).toBe(false);
  });
});

describe("reliability aggregateSeries", () => {
  it("computes medians, p95, rates and groups", () => {
    const runs = [
      normalizeRun(baseMmaRun({ durationMs: 100, exitCode: 0 })),
      normalizeRun(
        baseMmaRun({
          durationMs: 200,
          exitCode: 0,
          metrics: {
            llmRequests: 1,
            tokens: { prompt: 100, completion: 0, total: 100, cached: 90 },
            toolCalls: 10,
            visibleTextWords: 50,
            finalText: "ok",
          },
        }),
      ),
      normalizeRun(
        baseMmaRun({
          durationMs: 300,
          exitCode: 1,
          metrics: {
            llmRequests: 1,
            tokens: { prompt: 100, completion: 0, total: 300, cached: 50 },
            toolCalls: 20,
            visibleTextWords: 80,
            finalText: "",
          },
          build: { attempted: true, buildStatus: 1 },
        }),
      ),
      normalizeRun({
        runId: "p2-opencode",
        harness: "opencode",
        promptId: "p2",
        exitCode: 0,
        timedOut: true,
        durationMs: 400,
        metrics: {
          llmRequestCount: 2,
          tokens: { input: 100, output: 0, cache: { read: 100, write: 0 } },
          toolCalls: 30,
          visibleTextWords: 10,
          finalText: "done",
        },
        build: { attempted: false },
      }),
    ];
    const summary = aggregateSeries(runs);
    const o = summary.overall;
    expect(o.n).toBe(4);
    expect(o.passed).toBe(2);
    expect(o.successRate).toBe(0.5);
    expect(o.exitZeroCount).toBe(3);
    expect(o.timedOutCount).toBe(1);
    expect(o.medianWallMs).toBe(250);
    expect(o.p95WallMs).toBe(400);
    expect(o.medianTokens).toBe(125);
    expect(o.p95Tokens).toBe(300);
    expect(o.cacheHitRate).toBeCloseTo(0.5, 10);
    expect(o.medianToolCalls).toBe(15);
    expect(o.p95ToolCalls).toBe(30);
    expect(o.maxVisibleWords).toBe(80);
    expect(o.buildPassRate).toBe(2 / 3);
    expect(o.finalAnswerCount).toBe(3);
    expect(o.finalAnswerRate).toBe(0.75);

    expect(summary.groups.map((g) => `${g.promptId}:${g.harness}`)).toEqual([
      "p1:mma",
      "p2:opencode",
    ]);
    expect(summary.groups[0].n).toBe(3);
    expect(summary.groups[0].medianWallMs).toBe(200);
    expect(summary.groups[0].buildPassRate).toBe(2 / 3);
    expect(summary.groups[1].n).toBe(1);
    expect(summary.groups[1].p95WallMs).toBe(400);
  });

  it("handles an empty series without NaN or null crashes", () => {
    const summary = aggregateSeries([]);
    expect(summary.overall).toEqual({
      n: 0,
      passed: 0,
      successRate: 0,
      exitZeroCount: 0,
      timedOutCount: 0,
      medianWallMs: null,
      p95WallMs: null,
      medianTokens: null,
      p95Tokens: null,
      cacheHitRate: null,
      medianToolCalls: null,
      p95ToolCalls: null,
      maxVisibleWords: null,
      buildPassRate: null,
      finalAnswerCount: 0,
      finalAnswerRate: 0,
    });
    expect(summary.groups).toEqual([]);
  });
});

describe("reliability evaluateThresholds", () => {
  it("fails an empty series (INV-R1)", () => {
    const verdict = evaluateThresholds(aggregateSeries([]), GOOD_THRESHOLDS);
    expect(verdict.passed).toBe(false);
    expect(verdict.failures).toEqual(["empty series: no runs"]);
  });

  it("passes a green series", () => {
    const runs: NormalizedRun[] = [1, 2, 3, 4].map((i) =>
      normalizeRun(
        baseMmaRun({
          runId: `p${i % 2 === 0 ? 1 : 2}-mma-r${i}`,
          promptId: i % 2 === 0 ? "p1" : "p2",
          durationMs: 60_000 * i,
          metrics: {
            llmRequests: 5,
            tokens: { prompt: 1000, completion: 100, total: 1100 * i, cached: 950 },
            toolCalls: 10 * i,
            visibleTextWords: 100 * i,
            finalText: "answer",
          },
        }),
      ),
    );
    const verdict = evaluateThresholds(aggregateSeries(runs), GOOD_THRESHOLDS);
    expect(verdict).toEqual({ passed: true, failures: [] });
  });

  it("fails the current known p1-mma exit=1 on requireExitZero", () => {
    const p1 = normalizeRun(readJson(join(BENCH_DIR, "p1-mma.json")));
    const verdict = evaluateThresholds(aggregateSeries([p1]), {
      requireExitZero: true,
      successRate: 1,
      minCacheHitRate: 0.92,
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.failures.some((f) => f.includes("requireExitZero"))).toBe(true);
    expect(verdict.failures.some((f) => f.includes("minCacheHitRate"))).toBe(true);
    expect(verdict.failures.some((f) => f.includes("successRate"))).toBe(true);
  });

  it("reports each threshold failure with a reason", () => {
    const bad = normalizeRun(
      baseMmaRun({
        exitCode: 1,
        timedOut: false,
        durationMs: 16 * 60_000,
        metrics: {
          llmRequests: 1,
          tokens: { prompt: 100, completion: 0, total: 20_000, cached: 10 },
          toolCalls: 150,
          visibleTextWords: 2000,
          finalText: "",
        },
        build: { attempted: true, buildStatus: 1 },
      }),
    );
    const summary = aggregateSeries([bad]);
    const verdict = evaluateThresholds(summary, {
      minRuns: 2,
      successRate: 1,
      requireExitZero: true,
      requireBuildOk: true,
      requireMinFinalAnswer: true,
      maxP95WallMin: 15,
      maxMedianTokens: 10_000,
      minCacheHitRate: 0.9,
      maxP95ToolCalls: 100,
      maxVisibleWords: 1000,
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.failures).toEqual([
      "minRuns: 1 < 2",
      "successRate: 0.0% < 100.0%",
      "requireExitZero: 1 run(s) with non-zero exit code",
      "requireBuildOk: build pass rate 0.0% < 100.0%",
      "requireMinFinalAnswer: 1 run(s) without final answer",
      "maxP95WallMin: p95 16.0 min > 15 min",
      "maxMedianTokens: median 20000 > 10000",
      "minCacheHitRate: 10.0% < 90.0%",
      "maxP95ToolCalls: p95 150 > 100",
      "maxVisibleWords: 2000 > 1000",
    ]);
  });

  it("fails thresholds when required metrics have no data", () => {
    const bare = normalizeRun({ runId: "bare", harness: "mma", promptId: "p1", exitCode: 0, timedOut: false });
    const summary: SeriesSummary = aggregateSeries([bare]);
    const verdict = evaluateThresholds(summary, {
      requireBuildOk: true,
      requireMinFinalAnswer: true,
      maxMedianTokens: 1000,
      minCacheHitRate: 0.5,
      maxP95ToolCalls: 10,
      maxVisibleWords: 10,
    });
    expect(verdict.passed).toBe(false);
    expect(verdict.failures).toEqual([
      "requireBuildOk: no build data",
      "requireMinFinalAnswer: 1 run(s) without final answer",
      "maxMedianTokens: no token data",
      "minCacheHitRate: no cache data",
      "maxP95ToolCalls: no tool call data",
      "maxVisibleWords: no visible words data",
    ]);
  });
});

describe("reliability-eval runner seam (offline)", () => {
  it("parses CLI flags with defaults and validation", () => {
    const fixed = new Date("2026-12-21T14:05:09.000Z");
    const defaults = parseArgs([], fixed);
    expect(defaults).toEqual({
      prompts: ["p1", "p2"],
      reps: 2,
      timeoutMin: 15,
      out: "bench/reliability/2026-12-21-14-05-09",
      thresholdsPath: "bench/landing-bench/thresholds.json",
      force: false,
      dryRun: false,
      stamp: "2026-12-21-14-05-09",
    });
    const custom = parseArgs(
      [
        "--prompts",
        "p1, p3",
        "--reps=3",
        "--timeout-min",
        "20",
        "--out",
        "tmp/out",
        "--thresholds",
        "t.json",
        "--force",
        "--dry-run",
      ],
      fixed,
    );
    expect(custom.prompts).toEqual(["p1", "p3"]);
    expect(custom.reps).toBe(3);
    expect(custom.timeoutMin).toBe(20);
    expect(custom.out).toBe("tmp/out");
    expect(custom.thresholdsPath).toBe("t.json");
    expect(custom.force).toBe(true);
    expect(custom.dryRun).toBe(true);
    expect(() => parseArgs(["--reps", "0"])).toThrow(/positive integer/);
    expect(() => parseArgs(["--timeout-min", "x"])).toThrow(/positive number/);
    expect(() => parseArgs(["--prompts", ","])).toThrow(/at least one/);
    expect(() => parseArgs(["--force=1"])).toThrow(/does not take a value/);
    expect(() => parseArgs(["--unknown", "1"])).toThrow(/unknown option/);
    expect(() => parseArgs(["--reps"])).toThrow(/requires a value/);
    expect(() => parseArgs(["bare"])).toThrow(/unexpected argument/);
  });

  it("builds a deterministic sequential plan with fresh stamps", () => {
    const opts = parseArgs(["--prompts", "p1,p2", "--reps", "2", "--timeout-min", "7"], new Date("2026-12-21T00:00:00.000Z"));
    const plans = buildPlan(opts, "/repo");
    expect(plans).toHaveLength(4);
    expect(plans.map((p) => `${p.promptId}#${p.rep}`)).toEqual(["p1#1", "p1#2", "p2#1", "p2#2"]);
    expect(new Set(plans.map((p) => p.stamp)).size).toBe(4);
    expect(plans[0].stamp).toBe("2026-12-21-00-00-00-p1-r1");
    expect(plans[0].args).toEqual([
      "bench/landing-bench/run-bench.mjs",
      "--only",
      "p1-mma",
      "--stamp",
      "2026-12-21-00-00-00-p1-r1",
      "--force",
      "--timeout-min",
      "7",
    ]);
    expect(plans[0].resultPath.replace(/\\/g, "/")).toBe(
      "/repo/bench/landing-bench/results/2026-12-21-00-00-00-p1-r1/p1-mma.json",
    );
  });

  it("turns a missing result into a failed run entry", () => {
    const opts = parseArgs(["--prompts", "p1", "--reps", "1"], new Date("2026-12-21T00:00:00.000Z"));
    const [plan] = buildPlan(opts, "/repo");
    const run = missingRun(plan);
    expect(run.success).toBe(false);
    expect(run.exitCode).toBe(-1);
    expect(run.runId).toBe("p1-mma-r1");
    expect(run.error).toContain("missing result JSON");
    expect(run.tokens).toBeNull();
    expect(run.buildOk).toBeNull();
  });

  it("runs an injected series, writes deterministic artifacts and renders markdown", () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-reliability-"));
    tempDirs.push(dir);
    const thresholdsPath = join(dir, "thresholds.json");
    writeFileSync(thresholdsPath, JSON.stringify(GOOD_THRESHOLDS));
    const outDir = join(dir, "out");
    const opts = parseArgs(
      ["--prompts", "p1", "--reps", "2", "--out", outDir, "--thresholds", thresholdsPath, "--force"],
      new Date("2026-12-21T00:00:00.000Z"),
    );
    const fakeExecute = (plan: ReturnType<typeof buildPlan>[number]): NormalizedRun =>
      normalizeRun(
        baseMmaRun({
          runId: `${plan.runId}-r${plan.rep}`,
          promptId: plan.promptId,
          durationMs: 1000 * plan.rep,
        }),
      );
    const result = runSeries(opts, dir, fakeExecute);
    expect(result.verdict).toEqual({ passed: true, failures: [] });
    expect(result.runs).toHaveLength(2);
    expect(existsSync(join(outDir, "summary.json"))).toBe(true);
    expect(existsSync(join(outDir, "verdict.json"))).toBe(true);
    expect(existsSync(join(outDir, "summary.md"))).toBe(true);

    const verdictText = readFileSync(join(outDir, "verdict.json"), "utf8");
    const verdict = JSON.parse(verdictText) as { passed: boolean; failures: string[]; thresholds: unknown };
    expect(verdict.passed).toBe(true);
    expect(verdict.failures).toEqual([]);
    expect(verdict.thresholds).toEqual(GOOD_THRESHOLDS);
    expect(verdictText).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);

    const summary = JSON.parse(readFileSync(join(outDir, "summary.json"), "utf8")) as {
      summary: SeriesSummary;
      runs: NormalizedRun[];
    };
    expect(summary.runs).toHaveLength(2);
    expect(summary.summary.overall.n).toBe(2);

    const md = renderSummaryMd(result.runs, result.summary, result.verdict);
    expect(md).toContain("Verdict: **PASS**");
    expect(md).toContain("## Groups");
    expect(md).toContain("p1-mma-r1");

    const failed = evaluateThresholds(result.summary, { requireExitZero: true, minRuns: 5 });
    const failedMd = renderSummaryMd(
      [missingRun(buildPlan(opts, dir)[0])],
      aggregateSeries([missingRun(buildPlan(opts, dir)[0])]),
      failed,
    );
    expect(failedMd).toContain("Verdict: **FAIL**");
    expect(failedMd).toContain("Failures:");
    expect(failedMd).toContain("n/a");
  });
});
