/** Reliability eval series core: pure normalization, aggregation, thresholds.
 * Spec: docs/specs/2026-12-21-agent-efficiency-quiet-design.md §2.3. */

export interface NormalizedTokens { prompt: number; completion: number; total: number; cached: number | null; }
export interface NormalizedScan { fileCount: number; loc: number; sourceFileCount: number; hasReact: boolean; }
export interface NormalizedRun {
  runId: string;
  harness: string;
  promptId: string;
  exitCode: number | null;
  timedOut: boolean;
  success: boolean;
  wallMs: number;
  llmRequests: number | null;
  tokens: NormalizedTokens | null;
  cacheHitRate: number | null;
  toolCalls: number | null;
  visibleTextWords: number | null;
  finalText: string;
  hasFinalAnswer: boolean;
  buildOk: boolean | null;
  scan: NormalizedScan | null;
  error?: string;
}
export interface SeriesAggregate {
  n: number;
  passed: number;
  successRate: number;
  exitZeroCount: number;
  timedOutCount: number;
  medianWallMs: number | null;
  p95WallMs: number | null;
  medianTokens: number | null;
  p95Tokens: number | null;
  cacheHitRate: number | null;
  medianToolCalls: number | null;
  p95ToolCalls: number | null;
  maxVisibleWords: number | null;
  buildPassRate: number | null;
  finalAnswerCount: number;
  finalAnswerRate: number;
}
export interface SeriesGroup extends SeriesAggregate { promptId: string; harness: string; }
export interface SeriesSummary { overall: SeriesAggregate; groups: SeriesGroup[]; }
export interface ReliabilityThresholds {
  minRuns?: number;
  successRate?: number;
  requireExitZero?: boolean;
  requireBuildOk?: boolean;
  requireMinFinalAnswer?: boolean;
  maxP95WallMin?: number;
  maxMedianTokens?: number;
  minCacheHitRate?: number;
  maxP95ToolCalls?: number;
  maxVisibleWords?: number;
}
export interface ThresholdVerdict { passed: boolean; failures: string[]; }

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function numOrNull(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function strOr(v: unknown, fallback: string): string {
  return typeof v === "string" ? v : fallback;
}

function normalizeTokens(raw: Record<string, unknown> | null): { tokens: NormalizedTokens | null; cacheHitRate: number | null } {
  if (!raw) return { tokens: null, cacheHitRate: null };

  // mma shape: { prompt, completion, total, cached }
  if ("prompt" in raw || "completion" in raw || "cached" in raw) {
    const prompt = numOrNull(raw.prompt) ?? 0;
    const completion = numOrNull(raw.completion) ?? 0;
    const total = numOrNull(raw.total) ?? prompt + completion;
    const cached = numOrNull(raw.cached);
    const cacheHitRate = cached !== null && prompt > 0 ? cached / prompt : null;
    return { tokens: { prompt, completion, total, cached }, cacheHitRate };
  }

  // opencode shape: { input, output, reasoning, cache: { read, write } }
  // or the flat parser output { input, output, reasoning, cacheRead, cacheWrite }.
  const input = numOrNull(raw.input);
  const output = numOrNull(raw.output);
  const nestedCache = isRecord(raw.cache) ? raw.cache : null;
  const cacheRead = (nestedCache ? numOrNull(nestedCache.read) : null) ?? numOrNull(raw.cacheRead);
  const cacheWrite = (nestedCache ? numOrNull(nestedCache.write) : null) ?? numOrNull(raw.cacheWrite) ?? 0;
  if (input === null && output === null && cacheRead === null) {
    return { tokens: null, cacheHitRate: null };
  }
  const inp = input ?? 0;
  const out = output ?? 0;
  const reasoning = numOrNull(raw.reasoning) ?? 0;
  const prompt = inp + (cacheRead ?? 0) + cacheWrite;
  const completion = out + reasoning;
  const total = numOrNull(raw.total) ?? inp + out;
  const denom = inp + (cacheRead ?? 0);
  const cacheHitRate = cacheRead !== null && denom > 0 ? cacheRead / denom : null;
  return { tokens: { prompt, completion, total, cached: cacheRead }, cacheHitRate };
}

/** Normalize one bench run JSON (raw run file or flat summary.json entry). */
export function normalizeRun(raw: unknown): NormalizedRun {
  const r = isRecord(raw) ? raw : {};
  const m = isRecord(r.metrics) ? r.metrics : r;
  const harness = strOr(r.harness, "unknown");
  const promptId = strOr(r.promptId, "unknown");
  const runId = strOr(r.runId, `${promptId}-${harness}`);
  const exitCode = numOrNull(r.exitCode);
  const timedOut = r.timedOut === true;
  const wallMs = numOrNull(r.wallMs) ?? numOrNull(r.durationMs) ?? 0;

  const rawTokens = isRecord(m.tokens) ? m.tokens : null;
  const { tokens, cacheHitRate } = normalizeTokens(rawTokens);
  const finalText = strOr(m.finalText, "");
  const build = isRecord(r.build) ? r.build : null;
  const buildOk = build && build.attempted === true ? build.buildStatus === 0 : null;
  const rawScan = isRecord(r.scan) ? r.scan : isRecord(r.files) ? r.files : null;
  const scan: NormalizedScan | null = rawScan
    ? {
        fileCount: numOrNull(rawScan.fileCount) ?? 0,
        loc: numOrNull(rawScan.loc) ?? 0,
        sourceFileCount: numOrNull(rawScan.sourceFileCount) ?? 0,
        hasReact: rawScan.hasReact === true,
      }
    : null;

  const error = typeof r.error === "string" ? r.error : undefined;
  return {
    runId,
    harness,
    promptId,
    exitCode,
    timedOut,
    success: exitCode === 0 && !timedOut,
    wallMs,
    llmRequests: numOrNull(m.llmRequests) ?? numOrNull(m.llmRequestCount) ?? null,
    tokens,
    cacheHitRate,
    toolCalls: numOrNull(m.toolCalls),
    visibleTextWords: numOrNull(m.visibleTextWords),
    finalText,
    hasFinalAnswer: finalText.trim().length > 0,
    buildOk,
    scan,
    ...(error !== undefined ? { error } : {}),
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function p95(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(0.95 * sorted.length) - 1));
  return sorted[idx];
}

function numbers(values: Array<number | null>): number[] {
  return values.filter((v): v is number => v !== null);
}

/** Aggregate normalized runs (overall and per promptId+harness). */
export function aggregateSeries(runs: NormalizedRun[]): SeriesSummary {
  const aggregate = (list: NormalizedRun[]): SeriesAggregate => {
    const n = list.length;
    const passed = list.filter((r) => r.success).length;
    const walls = list.map((r) => r.wallMs);
    const tokens = numbers(list.map((r) => r.tokens?.total ?? null));
    const cacheRates = numbers(list.map((r) => r.cacheHitRate));
    const tools = numbers(list.map((r) => r.toolCalls));
    const words = numbers(list.map((r) => r.visibleTextWords));
    const builds = list.map((r) => r.buildOk).filter((v): v is boolean => v !== null);
    const finalAnswerCount = list.filter((r) => r.hasFinalAnswer).length;
    return {
      n,
      passed,
      successRate: n > 0 ? passed / n : 0,
      exitZeroCount: list.filter((r) => r.exitCode === 0).length,
      timedOutCount: list.filter((r) => r.timedOut).length,
      medianWallMs: median(walls),
      p95WallMs: p95(walls),
      medianTokens: median(tokens),
      p95Tokens: p95(tokens),
      cacheHitRate: median(cacheRates),
      medianToolCalls: median(tools),
      p95ToolCalls: p95(tools),
      maxVisibleWords: words.length > 0 ? words.reduce((a, b) => Math.max(a, b), words[0]) : null,
      buildPassRate: builds.length > 0 ? builds.filter(Boolean).length / builds.length : null,
      finalAnswerCount,
      finalAnswerRate: n > 0 ? finalAnswerCount / n : 0,
    };
  };

  const buckets = new Map<string, { promptId: string; harness: string; runs: NormalizedRun[] }>();
  for (const run of runs) {
    const key = `${run.promptId}\u0000${run.harness}`;
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { promptId: run.promptId, harness: run.harness, runs: [] };
      buckets.set(key, bucket);
    }
    bucket.runs.push(run);
  }
  const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const groups: SeriesGroup[] = [...buckets.values()]
    .sort((a, b) => cmp(a.promptId, b.promptId) || cmp(a.harness, b.harness))
    .map((b) => ({ promptId: b.promptId, harness: b.harness, ...aggregate(b.runs) }));

  return { overall: aggregate(runs), groups };
}

function pct(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

/** Check series thresholds; empty series is always a failure (INV-R1). */
export function evaluateThresholds(
  summary: SeriesSummary,
  thresholds: ReliabilityThresholds,
): ThresholdVerdict {
  const o = summary.overall;
  if (o.n === 0) return { passed: false, failures: ["empty series: no runs"] };

  const failures: string[] = [];
  if (thresholds.minRuns !== undefined && o.n < thresholds.minRuns) {
    failures.push(`minRuns: ${o.n} < ${thresholds.minRuns}`);
  }
  if (thresholds.successRate !== undefined && o.successRate < thresholds.successRate) {
    failures.push(`successRate: ${pct(o.successRate)} < ${pct(thresholds.successRate)}`);
  }
  if (thresholds.requireExitZero && o.exitZeroCount !== o.n) {
    failures.push(`requireExitZero: ${o.n - o.exitZeroCount} run(s) with non-zero exit code`);
  }
  if (thresholds.requireBuildOk) {
    if (o.buildPassRate === null) failures.push("requireBuildOk: no build data");
    else if (o.buildPassRate < 1) failures.push(`requireBuildOk: build pass rate ${pct(o.buildPassRate)} < 100.0%`);
  }
  if (thresholds.requireMinFinalAnswer && o.finalAnswerCount !== o.n) {
    failures.push(`requireMinFinalAnswer: ${o.n - o.finalAnswerCount} run(s) without final answer`);
  }
  if (thresholds.maxP95WallMin !== undefined) {
    const p95WallMs = o.p95WallMs ?? 0;
    const maxMs = thresholds.maxP95WallMin * 60_000;
    if (p95WallMs > maxMs) {
      failures.push(
        `maxP95WallMin: p95 ${(p95WallMs / 60_000).toFixed(1)} min > ${thresholds.maxP95WallMin} min`,
      );
    }
  }
  if (thresholds.maxMedianTokens !== undefined) {
    if (o.medianTokens === null) failures.push("maxMedianTokens: no token data");
    else if (o.medianTokens > thresholds.maxMedianTokens) {
      failures.push(`maxMedianTokens: median ${o.medianTokens} > ${thresholds.maxMedianTokens}`);
    }
  }
  if (thresholds.minCacheHitRate !== undefined) {
    if (o.cacheHitRate === null) failures.push("minCacheHitRate: no cache data");
    else if (o.cacheHitRate < thresholds.minCacheHitRate) {
      failures.push(`minCacheHitRate: ${pct(o.cacheHitRate)} < ${pct(thresholds.minCacheHitRate)}`);
    }
  }
  if (thresholds.maxP95ToolCalls !== undefined) {
    if (o.p95ToolCalls === null) failures.push("maxP95ToolCalls: no tool call data");
    else if (o.p95ToolCalls > thresholds.maxP95ToolCalls) {
      failures.push(`maxP95ToolCalls: p95 ${o.p95ToolCalls} > ${thresholds.maxP95ToolCalls}`);
    }
  }
  if (thresholds.maxVisibleWords !== undefined) {
    if (o.maxVisibleWords === null) failures.push("maxVisibleWords: no visible words data");
    else if (o.maxVisibleWords > thresholds.maxVisibleWords) {
      failures.push(`maxVisibleWords: ${o.maxVisibleWords} > ${thresholds.maxVisibleWords}`);
    }
  }
  return { passed: failures.length === 0, failures };
}
