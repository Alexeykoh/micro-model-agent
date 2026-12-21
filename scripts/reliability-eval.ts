/**
 * Reliability eval series CLI: runs mma landing-bench sequentially with a
 * fresh stamp per prompt/rep, aggregates with the pure reliability core,
 * writes summary.json / verdict.json / summary.md and exits 1 on any failed
 * threshold. Live model calls only — never part of quality/CI.
 *
 * Usage: bun run evals:reliability [--prompts p1,p2] [--reps 2]
 *        [--timeout-min 15] [--out <dir>] [--thresholds <path>]
 *        [--force] [--dry-run]
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  aggregateSeries,
  evaluateThresholds,
  normalizeRun,
  type NormalizedRun,
  type ReliabilityThresholds,
  type SeriesSummary,
  type ThresholdVerdict,
} from "../src/modules/evals/reliability";

export interface SeriesOptions {
  prompts: string[];
  reps: number;
  timeoutMin: number;
  out: string;
  thresholdsPath: string;
  force: boolean;
  dryRun: boolean;
  stamp: string;
}

export interface PlannedRun {
  promptId: string;
  rep: number;
  runId: string;
  stamp: string;
  resultPath: string;
  args: string[];
}

export type RunExecutor = (plan: PlannedRun) => NormalizedRun;

export interface SeriesResult {
  runs: NormalizedRun[];
  summary: SeriesSummary;
  verdict: ThresholdVerdict;
}

function defaultStamp(now: Date): string {
  return now.toISOString().replace(/[:T]/g, "-").slice(0, 19);
}

/** Parse CLI argv (pure; `now` injectable for deterministic tests). */
export function parseArgs(argv: string[], now = new Date()): SeriesOptions {
  const opts: SeriesOptions = {
    prompts: ["p1", "p2"],
    reps: 2,
    timeoutMin: 15,
    out: "",
    thresholdsPath: "bench/landing-bench/thresholds.json",
    force: false,
    dryRun: false,
    stamp: defaultStamp(now),
  };
  const booleanFlags = new Set(["force", "dry-run"]);
  const valueFlags = new Set(["prompts", "reps", "timeout-min", "out", "thresholds"]);
  for (let i = 0; i < argv.length; i++) {
    const raw = argv[i];
    if (!raw.startsWith("--")) throw new Error(`unexpected argument: ${raw}`);
    const eq = raw.indexOf("=");
    const name = eq >= 0 ? raw.slice(2, eq) : raw.slice(2);
    if (booleanFlags.has(name)) {
      if (eq >= 0) throw new Error(`--${name} does not take a value`);
      if (name === "force") opts.force = true;
      else opts.dryRun = true;
      continue;
    }
    if (!valueFlags.has(name)) throw new Error(`unknown option: --${name}`);
    const value = eq >= 0 ? raw.slice(eq + 1) : argv[++i];
    if (value === undefined || value === "") throw new Error(`--${name} requires a value`);
    if (name === "prompts") {
      const prompts = value.split(",").map((p) => p.trim()).filter(Boolean);
      if (prompts.length === 0) throw new Error("--prompts requires at least one id");
      opts.prompts = prompts;
    } else if (name === "reps") {
      const reps = Number(value);
      if (!Number.isInteger(reps) || reps < 1) throw new Error("--reps must be a positive integer");
      opts.reps = reps;
    } else if (name === "timeout-min") {
      const timeoutMin = Number(value);
      if (!Number.isFinite(timeoutMin) || timeoutMin <= 0) {
        throw new Error("--timeout-min must be a positive number");
      }
      opts.timeoutMin = timeoutMin;
    } else if (name === "out") {
      opts.out = value;
    } else if (name === "thresholds") {
      opts.thresholdsPath = value;
    }
  }
  if (!opts.out) opts.out = `bench/reliability/${opts.stamp}`;
  return opts;
}

/** Expand prompts × reps into sequential bench invocations. */
export function buildPlan(opts: SeriesOptions, repoRoot: string): PlannedRun[] {
  const plans: PlannedRun[] = [];
  for (const promptId of opts.prompts) {
    for (let rep = 1; rep <= opts.reps; rep++) {
      const runId = `${promptId}-mma`;
      const stamp = `${opts.stamp}-${promptId}-r${rep}`;
      plans.push({
        promptId,
        rep,
        runId,
        stamp,
        resultPath: join(repoRoot, "bench/landing-bench/results", stamp, `${runId}.json`),
        args: [
          "bench/landing-bench/run-bench.mjs",
          "--only",
          runId,
          "--stamp",
          stamp,
          "--force",
          "--timeout-min",
          String(opts.timeoutMin),
        ],
      });
    }
  }
  return plans;
}

/** Failed run entry used when the bench produced no readable result JSON. */
export function missingRun(plan: PlannedRun, reason = "missing result JSON"): NormalizedRun {
  return normalizeRun({
    runId: `${plan.runId}-r${plan.rep}`,
    harness: "mma",
    promptId: plan.promptId,
    exitCode: -1,
    timedOut: false,
    durationMs: 0,
    error: `${reason}: ${plan.resultPath}`,
  });
}

/** Default executor: invoke run-bench.mjs, then normalize its result file. */
export function defaultExecutor(repoRoot: string): RunExecutor {
  return (plan) => {
    const proc = spawnSync("bun", plan.args, { cwd: repoRoot, stdio: "inherit", windowsHide: true });
    if (proc.error) return missingRun(plan, `spawn failed: ${proc.error.message}`);
    if (!existsSync(plan.resultPath)) {
      return missingRun(plan, `missing result JSON (bench exit ${proc.status ?? "null"})`);
    }
    try {
      return normalizeRun(JSON.parse(readFileSync(plan.resultPath, "utf8")) as unknown);
    } catch (e) {
      return missingRun(plan, `unreadable result JSON: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
}

function fmtNum(value: number | null, digits = 0): string {
  return value === null ? "n/a" : value.toFixed(digits);
}

function fmtPct(rate: number | null): string {
  return rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;
}

function fmtBool(value: boolean | null): string {
  return value === null ? "n/a" : value ? "yes" : "no";
}

/** Render deterministic Markdown summary (no timestamps). */
export function renderSummaryMd(
  runs: NormalizedRun[],
  summary: SeriesSummary,
  verdict: ThresholdVerdict,
): string {
  const o = summary.overall;
  const lines: string[] = [
    "# Reliability eval series",
    "",
    `Verdict: **${verdict.passed ? "PASS" : "FAIL"}**`,
    "",
  ];
  if (verdict.failures.length > 0) {
    lines.push("Failures:", ...verdict.failures.map((f) => `- ${f}`), "");
  }
  lines.push(
    "## Overall",
    "",
    "| metric | value |",
    "|---|---:|",
    `| runs | ${o.n} |`,
    `| passed | ${o.passed} |`,
    `| success rate | ${fmtPct(o.successRate)} |`,
    `| exit zero | ${o.exitZeroCount}/${o.n} |`,
    `| timed out | ${o.timedOutCount} |`,
    `| wall median | ${fmtNum(o.medianWallMs === null ? null : o.medianWallMs / 1000, 1)}s |`,
    `| wall p95 | ${fmtNum(o.p95WallMs === null ? null : o.p95WallMs / 1000, 1)}s |`,
    `| tokens median | ${fmtNum(o.medianTokens)} |`,
    `| tokens p95 | ${fmtNum(o.p95Tokens)} |`,
    `| cache hit | ${fmtPct(o.cacheHitRate)} |`,
    `| tool calls median | ${fmtNum(o.medianToolCalls, 1)} |`,
    `| tool calls p95 | ${fmtNum(o.p95ToolCalls, 1)} |`,
    `| max visible words | ${fmtNum(o.maxVisibleWords)} |`,
    `| build pass rate | ${fmtPct(o.buildPassRate)} |`,
    `| final answer rate | ${fmtPct(o.finalAnswerRate)} |`,
    "",
    "## Groups",
    "",
    "| prompt | harness | n | success | wall median | wall p95 | tokens median | cache hit | tools p95 | build | timeouts |",
    "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...summary.groups.map(
      (g) =>
        `| ${g.promptId} | ${g.harness} | ${g.n} | ${fmtPct(g.successRate)} | ` +
        `${fmtNum(g.medianWallMs === null ? null : g.medianWallMs / 1000, 1)}s | ` +
        `${fmtNum(g.p95WallMs === null ? null : g.p95WallMs / 1000, 1)}s | ` +
        `${fmtNum(g.medianTokens)} | ${fmtPct(g.cacheHitRate)} | ${fmtNum(g.p95ToolCalls, 1)} | ` +
        `${fmtPct(g.buildPassRate)} | ${g.timedOutCount} |`,
    ),
    "",
    "## Runs",
    "",
    "| run | prompt | harness | ok | exit | timed out | wall | tokens | cache hit | tools | words | final | build |",
    "|---|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ...runs.map(
      (r) =>
        `| ${r.runId} | ${r.promptId} | ${r.harness} | ${r.success ? "yes" : "no"} | ` +
        `${r.exitCode ?? "n/a"} | ${r.timedOut ? "yes" : "no"} | ${(r.wallMs / 1000).toFixed(1)}s | ` +
        `${r.tokens ? r.tokens.total : "n/a"} | ${fmtPct(r.cacheHitRate)} | ` +
        `${r.toolCalls ?? "n/a"} | ${r.visibleTextWords ?? "n/a"} | ` +
        `${fmtBool(r.hasFinalAnswer)} | ${fmtBool(r.buildOk)} |`,
    ),
    "",
  );
  return lines.join("\n");
}

/** Run the series (or a fake executor in tests), aggregate and write outputs. */
export function runSeries(opts: SeriesOptions, repoRoot: string, execute?: RunExecutor): SeriesResult {
  const plans = buildPlan(opts, repoRoot);
  const executor = execute ?? defaultExecutor(repoRoot);
  const runs = plans.map((plan) => executor(plan));
  const summary = aggregateSeries(runs);
  const thresholdsPath = resolve(repoRoot, opts.thresholdsPath);
  const thresholds = JSON.parse(readFileSync(thresholdsPath, "utf8")) as ReliabilityThresholds;
  const verdict = evaluateThresholds(summary, thresholds);

  const outDir = resolve(repoRoot, opts.out);
  mkdirSync(outDir, { recursive: true });
  writeFileSync(
    join(outDir, "summary.json"),
    `${JSON.stringify({ summary, runs }, null, 2)}\n`,
  );
  writeFileSync(
    join(outDir, "verdict.json"),
    `${JSON.stringify({ passed: verdict.passed, failures: verdict.failures, thresholds }, null, 2)}\n`,
  );
  writeFileSync(join(outDir, "summary.md"), renderSummaryMd(runs, summary, verdict));
  return { runs, summary, verdict };
}

function main(): void {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
  let opts: SeriesOptions;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`reliability-eval: ${e instanceof Error ? e.message : String(e)}\n`);
    process.exitCode = 1;
    return;
  }
  if (opts.dryRun) {
    const plans = buildPlan(opts, repoRoot);
    process.stdout.write(`dry-run: ${plans.length} run(s), out ${opts.out}\n`);
    for (const plan of plans) {
      process.stdout.write(`${plan.runId} r${plan.rep}: bun ${plan.args.join(" ")}\n`);
    }
    return;
  }
  const outDir = resolve(repoRoot, opts.out);
  if (!opts.force && existsSync(join(outDir, "summary.json"))) {
    process.stderr.write(`reliability-eval: ${outDir} already has summary.json (use --force to overwrite)\n`);
    process.exitCode = 1;
    return;
  }
  const result = runSeries(opts, repoRoot);
  process.stdout.write(
    `reliability-eval: ${result.verdict.passed ? "PASS" : "FAIL"} ` +
      `(${result.summary.overall.passed}/${result.summary.overall.n} passed) -> ${outDir}\n`,
  );
  for (const failure of result.verdict.failures) process.stdout.write(`  - ${failure}\n`);
  process.exitCode = result.verdict.passed ? 0 : 1;
}

if (import.meta.main) main();
