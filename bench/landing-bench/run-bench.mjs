// Benchmark runner: same model/provider (opencode-go / deepseek-v4.1-flash)
// in two harnesses (mma, opencode) on human-like React landing prompts.
//
// Usage (from repo root or worktree):
//   bun bench/landing-bench/run-bench.mjs [--stamp 2026-12-21] [--only p1-mma] [--timeout-min 15]
//
// Writes per-run metrics + transcript summary to results/<stamp>/<runId>.json
// and refreshes results/<stamp>/summary.json + summary.md.

// biome-ignore-all lint/suspicious/noConsole: CLI benchmark progress output.

import { spawn, spawnSync } from "node:child_process";
import { Database } from "bun:sqlite";
import {
  existsSync, mkdirSync, cpSync, copyFileSync, rmSync, readFileSync, writeFileSync,
  createWriteStream, readdirSync, statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve, relative, extname } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, "../..");
const prompts = JSON.parse(readFileSync(join(__dirname, "prompts.json"), "utf8"));
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const stamp = arg("stamp", new Date().toISOString().slice(0, 10));
const resultsDir = join(__dirname, "results", stamp);
mkdirSync(resultsDir, { recursive: true });
const timeoutMin = Number(arg("timeout-min", "15"));
const only = arg("only", null);
const tempRoot = join(process.env.TEMP || process.env.TMP || "/tmp", "opencode", "landing-bench");
const workspacesDir = join(tempRoot, "workspaces");
const rawDir = join(tempRoot, "raw");
const mmaTpl = join(tempRoot, "mma-config-template");
const ocCfgDir = join(tempRoot, "opencode-clean-config");
mkdirSync(workspacesDir, { recursive: true });
mkdirSync(rawDir, { recursive: true });

const MODEL = "deepseek-v4.1-flash";
const OC_MODEL = `opencode-go/${MODEL}`;
const home = homedir();
const ocExe = join(process.env.APPDATA || "", "npm/node_modules/@opencode/cli/bin/opencode.exe");
const opencodeBin = existsSync(ocExe) ? ocExe : "opencode";

function opencodeOAuthToken() {
  try {
    const db = new Database(join(home, ".local/share/opencode/opencode.db"), { readonly: true });
    const row = db.query("select value from credential where integration_id='opencode' and \"active\"=1").get();
    db.close();
    if (row?.value) {
      const o = JSON.parse(row.value);
      if (o.access) return o.access;
    }
  } catch {}
  try {
    const auth = JSON.parse(readFileSync(join(home, ".local/share/opencode/auth.json"), "utf8"));
    return auth["opencode-go"]?.key || "";
  } catch {
    return "";
  }
}

function prepareMmaTemplate() {
  rmSync(mmaTpl, { recursive: true, force: true });
  mkdirSync(join(mmaTpl, "config"), { recursive: true });
  const srcCfg = join(home, ".mma", "config");
  // Only these three config sections: no user MCP/browser/plugins/expert add-ons,
  // matching the clean opencode config (provider + model only).
  for (const f of ["core.json", "provider.json", "security.json"]) {
    cpSync(join(srcCfg, f), join(mmaTpl, "config", f));
  }
  const token = opencodeOAuthToken();
  if (!token) throw new Error("No OpenCode credential found for opencode-go");
  const providerPath = join(mmaTpl, "config", "provider.json");
  const provider = JSON.parse(readFileSync(providerPath, "utf8"));
  provider.provider.active = "opencode-go";
  provider.provider.models = { ...(provider.provider.models || {}), "opencode-go": MODEL };
  for (const e of provider.provider.entries || []) {
    if (e.type === "opencode-go") {
      e.baseUrl = "https://opencode.ai/zen/go/v1";
      e.label = "opencode-go";
      e.apiKey = token;
    }
  }
  writeFileSync(providerPath, JSON.stringify(provider, null, 2));

  const corePath = join(mmaTpl, "config", "core.json");
  const core = JSON.parse(readFileSync(corePath, "utf8"));
  core.model = MODEL;
  core.locale = "ru";
  core.promptProfile = "auto";
  writeFileSync(corePath, JSON.stringify(core, null, 2));

  const secPath = join(mmaTpl, "config", "security.json");
  const sec = JSON.parse(readFileSync(secPath, "utf8"));
  sec.security.bash.enabled = true;
  sec.security.bash.blacklist = [];
  sec.security.paths.enabled = false;
  writeFileSync(secPath, JSON.stringify(sec, null, 2));
}

function prepareOpencodeConfig() {
  rmSync(ocCfgDir, { recursive: true, force: true });
  mkdirSync(ocCfgDir, { recursive: true });
  writeFileSync(
    join(ocCfgDir, "opencode.jsonc"),
    JSON.stringify({
      $schema: "https://opencode.ai/config.json",
      // Isolate from user-global skills/web tools (user's opencode installs
      // frontend-design & ui-ux-pro-max globally, which derailed p1 into
      // downloading stock photos instead of coding).
      permission: {
        skill: "deny",
        webfetch: "deny",
        websearch: "deny",
      },
      providers: {
        "opencode-go": {
          models: {
            [MODEL]: { body: { temperature: 0.0, top_p: 1.0 } },
          },
        },
      },
    }, null, 2),
  );
}

function killTree(pid) {
  try {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true });
  } catch {
    try { process.kill(pid, "SIGKILL"); } catch {}
  }
}

function runProcess(cmd, cmdArgs, opts, outFile, errFile) {
  return new Promise((resolvePromise) => {
    const started = Date.now();
    const child = spawn(cmd, cmdArgs, { ...opts, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    const out = createWriteStream(outFile);
    const err = createWriteStream(errFile);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); out.write(d); });
    child.stderr.on("data", (d) => { stderr += d.toString(); err.write(d); });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, timeoutMin * 60 * 1000);
    child.on("error", (e) => {
      clearTimeout(timer);
      stderr += `\n[spawn error] ${e.message}`;
      out.end(); err.end();
      resolvePromise({ code: -1, signal: null, durationMs: Date.now() - started, timedOut, stdout, stderr });
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      out.end(); err.end();
      resolvePromise({ code, signal, durationMs: Date.now() - started, timedOut, stdout, stderr });
    });
  });
}

const words = (s) => (s || "").trim().split(/\s+/).filter(Boolean).length;
const chars = (s) => (s || "").length;

function parseMma(cfgDir, rawStdout, rawStderr) {
  const sessionsRoot = join(cfgDir, "sessions");
  if (!existsSync(sessionsRoot)) return { error: "no sessions dir" };
  const sessions = readdirSync(sessionsRoot)
    .map((name) => ({ name, path: join(sessionsRoot, name), mtime: statSync(join(sessionsRoot, name)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!sessions.length) return { error: "no session dirs" };
  const sessionDir = sessions[0].path;
  const logFiles = readdirSync(sessionDir)
    .filter((f) => /^session\.jsonl(?:\.\d+)?$/.test(f))
    .sort((a, b) => {
      const rot = (n) => (n === "session.jsonl" ? 0 : Number(n.split(".").pop()));
      return rot(b) - rot(a); // rotated .N older first, active file last
    });
  if (logFiles.length === 0) return { error: "no session.jsonl", sessionID: sessions[0].name };
  const events = logFiles.flatMap((f) =>
    readFileSync(join(sessionDir, f), "utf8").split(/\r?\n/).filter(Boolean).map((l) => {
      try { return JSON.parse(l); } catch { return null; }
    }),
  ).filter(Boolean);

  const typeCounts = {};
  for (const e of events) typeCounts[e.type] = (typeCounts[e.type] || 0) + 1;

  const llmRequests = events.filter((e) => e.type === "llm_request");
  const requestsByPurpose = {};
  for (const r of llmRequests) {
    const p = r.llmRequest?.purpose || "unknown";
    requestsByPurpose[p] = (requestsByPurpose[p] || 0) + 1;
  }
  const usages = events.filter((e) => e.type === "llm_usage");
  const tokens = usages.reduce((a, u) => ({
    prompt: a.prompt + (u.promptTokens || 0),
    completion: a.completion + (u.completionTokens || 0),
    total: a.total + (u.totalTokens || 0),
    cached: a.cached + (u.cachedTokens || 0),
  }), { prompt: 0, completion: 0, total: 0, cached: 0 });

  const toolCalls = events.filter((e) => e.type === "tool_call");
  const toolResults = events.filter((e) => e.type === "tool_result");
  const toolNames = {};
  for (const t of toolCalls) toolNames[t.tool || "unknown"] = (toolNames[t.tool || "unknown"] || 0) + 1;

  const assistantEvents = events.filter((e) => e.type === "assistant");
  const texts = assistantEvents.map((e) => e.content || "").filter((t) => t.trim().length > 0);
  const totalVisibleText = texts.join("\n");
  const finalText = texts[texts.length - 1] || "";

  const criticEvents = events.filter((e) => e.type === "critic_check");
  const firstTs = events.find((e) => e.ts)?.ts;
  const lastTs = [...events].reverse().find((e) => e.ts)?.ts;

  return {
    sessionID: sessions[0].name,
    firstTs, lastTs,
    eventTypes: typeCounts,
    llmRequests: llmRequests.length,
    requestsByPurpose,
    llmUsageEvents: usages.length,
    tokens,
    toolCalls: toolCalls.length,
    toolResults: toolResults.length,
    toolNames,
    assistantEvents: assistantEvents.length,
    assistantTextParts: texts.length,
    visibleTextChars: chars(totalVisibleText),
    visibleTextWords: words(totalVisibleText),
    finalText,
    finalChars: chars(finalText),
    finalWords: words(finalText),
    criticChecks: criticEvents.length,
    stderrTail: rawStderr.slice(-1000),
    rawStdoutTail: rawStdout.slice(-1000),
  };
}

function parseOpencode(rawStdout, rawStderr) {
  const lines = rawStdout.split(/\r?\n/).filter((l) => l.trim().startsWith("{"));
  const events = [];
  const badLines = [];
  for (const l of lines) {
    try { events.push(JSON.parse(l)); } catch { badLines.push(l); }
  }
  const typeCounts = {};
  for (const e of events) typeCounts[e.type] = (typeCounts[e.type] || 0) + 1;

  const steps = events.filter((e) => e.type === "step_finish");
  const tokens = steps.reduce((a, e) => {
    const t = e.part?.tokens || {};
    return {
      input: a.input + (t.input || 0),
      output: a.output + (t.output || 0),
      reasoning: a.reasoning + (t.reasoning || 0),
      cacheRead: a.cacheRead + (t.cache?.read || 0),
      cacheWrite: a.cacheWrite + (t.cache?.write || 0),
      total: a.total + (t.input || 0) + (t.output || 0),
    };
  }, { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 });

  const toolEvents = events.filter((e) => e.type === "tool_use");
  const toolNames = {};
  for (const t of toolEvents) {
    const n = t.part?.tool || "unknown";
    toolNames[n] = (toolNames[n] || 0) + 1;
  }
  const textEvents = events.filter((e) => e.type === "text" && (e.part?.text || "").trim().length > 0);
  const byMessage = new Map();
  for (const e of textEvents) {
    const id = e.part?.messageID || "unknown";
    byMessage.set(id, (byMessage.get(id) || "") + (e.part?.text || ""));
  }
  const messageTexts = [...byMessage.values()];
  const totalVisibleText = messageTexts.join("\n");
  const finalText = messageTexts[messageTexts.length - 1] || "";

  return {
    sessionIDs: [...new Set(events.map((e) => e.sessionID).filter(Boolean))],
    eventTypes: typeCounts,
    llmSteps: events.filter((e) => e.type === "step_start").length,
    llmRequestCount: steps.length,
    requestsByPurpose: { agent: steps.length },
    tokens,
    toolCalls: toolEvents.length,
    toolResults: toolEvents.length,
    toolNames,
    assistantEvents: byMessage.size,
    assistantTextParts: textEvents.length,
    visibleTextChars: chars(totalVisibleText),
    visibleTextWords: words(totalVisibleText),
    finalText,
    finalChars: chars(finalText),
    finalWords: words(finalText),
    badLines: badLines.length,
    stderrTail: rawStderr.slice(-1000),
    rawStdoutTail: rawStdout.slice(-1000),
  };
}

const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", ".vite", ".next"]);
const CODE_EXT = new Set([".js", ".jsx", ".ts", ".tsx", ".css", ".scss", ".html", ".json", ".md", ".svg"]);
function scanWorkspace(dir) {
  const files = [];
  let loc = 0;
  function walk(d) {
    for (const ent of readdirSync(d, { withFileTypes: true })) {
      if (SKIP_DIRS.has(ent.name)) continue;
      const p = join(d, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile()) {
        const rel = relative(dir, p);
        const ext = extname(ent.name).toLowerCase();
        const size = statSync(p).size;
        let lines = 0;
        if (CODE_EXT.has(ext) && size < 2_000_000) {
          lines = readFileSync(p, "utf8").split(/\r?\n/).length;
          loc += lines;
        }
        files.push({ path: rel, size, lines });
      }
    }
  }
  walk(dir);
  const pkgPath = join(dir, "package.json");
  let pkg = null;
  if (existsSync(pkgPath)) {
    try {
      const p = JSON.parse(readFileSync(pkgPath, "utf8"));
      pkg = { name: p.name, scripts: p.scripts || {}, dependencies: p.dependencies || {}, devDependencies: p.devDependencies || {} };
    } catch {}
  }
  const hasReact = !!(pkg && (pkg.dependencies.react || pkg.devDependencies.react));
  const srcFiles = files.filter((f) => [".jsx", ".tsx", ".js", ".ts"].includes(extname(f.path).toLowerCase()));
  const hasNodeModules = existsSync(join(dir, "node_modules"));
  return {
    fileCount: files.length,
    loc,
    files: files.slice(0, 80),
    packageJson: pkg,
    hasReact,
    sourceFileCount: srcFiles.length,
    hasNodeModules,
  };
}

function buildCheck(workspace, scan) {
  if (!scan.packageJson) return { attempted: false, reason: "no package.json" };
  const needsInstall = !existsSync(join(workspace, "node_modules"));
  let install = null;
  if (needsInstall) {
    const r = spawnSync("bun", ["install"], { cwd: workspace, encoding: "utf8", timeout: 240_000, windowsHide: true });
    install = { status: r.status, stdoutTail: (r.stdout || "").slice(-500), stderrTail: (r.stderr || "").slice(-500), error: r.error?.message };
  }
  if (scan.packageJson.scripts?.build) {
    const r = spawnSync("bun", ["run", "build"], { cwd: workspace, encoding: "utf8", timeout: 240_000, windowsHide: true });
    return { attempted: true, install, buildScript: scan.packageJson.scripts.build, buildStatus: r.status, buildStdoutTail: (r.stdout || "").slice(-1000), buildStderrTail: (r.stderr || "").slice(-1000), buildError: r.error?.message };
  }
  return { attempted: false, install, reason: "no build script" };
}

function summarize(run) {
  const m = run.metrics || {};
  return {
    runId: run.runId, harness: run.harness, promptId: run.promptId,
    exitCode: run.exitCode, timedOut: run.timedOut,
    wallMs: run.durationMs,
    llmRequests: m.llmRequests ?? m.llmRequestCount,
    requestsByPurpose: m.requestsByPurpose,
    tokens: m.tokens,
    toolCalls: m.toolCalls,
    toolNames: m.toolNames,
    assistantTextParts: m.assistantTextParts,
    visibleTextChars: m.visibleTextChars,
    visibleTextWords: m.visibleTextWords,
    finalChars: m.finalChars,
    finalWords: m.finalWords,
    finalText: m.finalText,
    files: run.scan ? { fileCount: run.scan.fileCount, loc: run.scan.loc, sourceFileCount: run.scan.sourceFileCount, hasReact: run.scan.hasReact } : null,
    build: run.build,
  };
}

function writeSummary() {
  const files = readdirSync(resultsDir).filter((f) => /^(p\d+)-(mma|opencode)\.json$/.test(f));
  const runs = files.map((f) => JSON.parse(readFileSync(join(resultsDir, f), "utf8"))).sort((a, b) => a.promptId.localeCompare(b.promptId) || a.harness.localeCompare(b.harness));
  writeFileSync(join(resultsDir, "summary.json"), JSON.stringify(runs.map(summarize), null, 2));
  const rows = runs.map((r) => {
    const s = summarize(r);
    const tok = s.tokens ? (s.tokens.total ?? ((s.tokens.input || 0) + (s.tokens.output || 0))) : 0;
    return `| ${s.runId} | ${(s.wallMs / 1000).toFixed(1)}s | ${s.llmRequests ?? ""} | ${tok} | ${s.toolCalls ?? ""} | ${s.visibleTextChars ?? ""} / ${s.visibleTextWords ?? ""} | ${s.finalChars ?? ""} / ${s.finalWords ?? ""} | ${s.files?.fileCount ?? ""} / ${s.files?.loc ?? ""} | ${s.build?.buildStatus ?? (s.build?.reason || "")} |`;
  });
  const md = [
    "# Landing benchmark summary",
    "",
    "| run | wall | LLM reqs | tokens | tools | all visible text (chars / words) | final answer (chars / words) | files / LOC | build |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---|",
    ...rows,
    "",
  ].join("\n");
  writeFileSync(join(resultsDir, "summary.md"), md);
}

async function runOne(prompt, harness) {
  const runId = `${prompt.id}-${harness}`;
  if (only && only !== runId) return;
  const resultPath = join(resultsDir, `${runId}.json`);
  if (existsSync(resultPath) && !args.includes("--force")) {
    process.stdout.write(`skip existing ${runId}\n`);
    return;
  }
  const workspace = join(workspacesDir, runId);
  rmSync(workspace, { recursive: true, force: true });
  mkdirSync(workspace, { recursive: true });

  let cfgDir, cmd, cmdArgs, childEnv;
  if (harness === "mma") {
    cfgDir = join(tempRoot, `mma-cfg-${runId}`);
    rmSync(cfgDir, { recursive: true, force: true });
    mkdirSync(cfgDir, { recursive: true });
    cpSync(join(mmaTpl, "config"), join(cfgDir, "config"), { recursive: true });
    cmd = "bun";
    cmdArgs = ["run", "src/cli/main.ts", "-d", workspace, "-e", prompt.text];
    childEnv = { ...process.env, MMA_CONFIG_DIR: cfgDir };
  } else {
    cfgDir = join(tempRoot, `oc-cfg-${runId}`);
    rmSync(cfgDir, { recursive: true, force: true });
    mkdirSync(cfgDir, { recursive: true });
    copyFileSync(join(ocCfgDir, "opencode.jsonc"), join(cfgDir, "opencode.jsonc"));
    cmd = opencodeBin;
    cmdArgs = ["run", "--standalone", "--model", OC_MODEL, "--format", "json", "--auto", "--title", `bench ${runId}`, prompt.text];
    childEnv = { ...process.env, OPENCODE_CONFIG_DIR: cfgDir };
  }
  const outFile = join(rawDir, `${runId}.stdout.log`);
  const errFile = join(rawDir, `${runId}.stderr.log`);
  process.stdout.write(`[start] ${runId}\n`);
  const proc = await runProcess(cmd, cmdArgs, { cwd: harness === "mma" ? repoRoot : workspace, env: childEnv }, outFile, errFile);
  process.stdout.write(`[done] ${runId} exit=${proc.code} timedOut=${proc.timedOut} wall=${(proc.durationMs / 1000).toFixed(1)}s\n`);

  const metrics = harness === "mma"
    ? parseMma(cfgDir, proc.stdout, proc.stderr)
    : parseOpencode(proc.stdout, proc.stderr);
  const scan = scanWorkspace(workspace);
  const build = buildCheck(workspace, scan);
  const run = {
    runId, harness, promptId: prompt.id, prompt: prompt.text,
    model: MODEL, provider: "opencode-go",
    exitCode: proc.code, signal: proc.signal, timedOut: proc.timedOut, durationMs: proc.durationMs,
    workspace: relative(tempRoot, workspace),
    metrics, scan, build,
  };
  writeFileSync(resultPath, JSON.stringify(run, null, 2));
  writeSummary();
}

prepareMmaTemplate();
prepareOpencodeConfig();

// Minimal sufficient comparison: one clean pair (same prompt, both harnesses).
// Other prompt variants stay in prompts.json for a later, larger run if needed.
const order = [
  ["p1", "mma"], ["p1", "opencode"],
];
for (const [pid, harness] of order) {
  const prompt = prompts.find((p) => p.id === pid);
  await runOne(prompt, harness);
}
writeSummary();
process.stdout.write("ALL DONE\n");
