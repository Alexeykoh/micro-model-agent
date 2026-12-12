import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Command } from "commander";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildBuildCommands,
  type BuildCommandDeps,
} from "../../src/cli/build-commands";
import { createProgram } from "../../src/cli/commands";
import { currentExitCode, resetExitCode, setExitCode } from "../../src/cli/exit-code";
import { setLocale } from "../../src/i18n/index";
import type { BuildCatalog } from "../../src/modules/build";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const FIXTURES = join(REPO_ROOT, "tests", "fixtures", "build");
const CATALOG: BuildCatalog = {
  modules: [
    { name: "session", critical: true },
    { name: "execution", critical: false },
    { name: "indexer", critical: false },
    { name: "lsp", critical: false },
    { name: "mcp", critical: false },
    { name: "memory", critical: false },
    { name: "skills", critical: false },
    { name: "documents", critical: false },
    { name: "browser", critical: false },
  ],
  tools: [{ name: "bash", tags: ["shell"] }],
  plugins: ["notify"],
  surfaces: ["repl", "web", "daemon", "one-shot"],
  bases: ["core-v1"],
  mmaVersion: "0.26.3",
};

interface Harness {
  json: unknown[];
  lines: string[];
  failures: string[];
  deps: BuildCommandDeps;
}

function makeHarness(overrides: Partial<BuildCommandDeps> = {}): Harness {
  const state: Harness = {
    json: [],
    lines: [],
    failures: [],
    deps: {
      output: {
        line: (text) => state.lines.push(text),
        json: (value) => state.json.push(value),
      },
      fail: (message, code) => {
        state.failures.push(message);
        setExitCode(code ?? 1);
      },
      setExitCode,
      catalog: CATALOG,
      manifestExists: (path) => existsSync(path),
      readManifest: (path) => readFileSync(path, "utf8"),
      defaultManifestPath: () => join(FIXTURES, "valid.yaml"),
    },
  };
  state.deps = { ...state.deps, ...overrides };
  return state;
}

async function run(deps: BuildCommandDeps, argv: string[]): Promise<void> {
  const program = new Command();
  program.option("-j, --json");
  buildBuildCommands(program, deps);
  await program.parseAsync(["node", "mma", "build", ...argv]);
}

describe("mma build CLI (W-BC0): exit codes and --json", () => {
  beforeEach(() => {
    resetExitCode();
    setLocale("en");
  });
  afterEach(() => {
    resetExitCode();
    setLocale("en");
  });

  it("registers build commands on the real program", async () => {
    const program = await createProgram();
    const build = program.commands.find((command) => command.name() === "build");
    expect(build).toBeDefined();
    // W-BC1 добавил применение/откат профиля к describe/validate.
    expect(build!.commands.map((command) => command.name()).sort()).toEqual([
      "apply",
      "describe",
      "rollback",
      "validate",
    ]);
  });

  it("validate valid.yaml exits 0 and reports ok", async () => {
    const h = makeHarness();
    await run(h.deps, ["validate", join(FIXTURES, "valid.yaml"), "--json"]);
    expect(currentExitCode()).toBe(0);
    expect(h.failures).toEqual([]);
    const report = h.json[0] as { ok: boolean; edition: string };
    expect(report.ok).toBe(true);
    expect(report.edition).toBe("enterprise-pilot");
  });

  it("validate invalid schema exits 1 and prints issues", async () => {
    const h = makeHarness();
    await run(h.deps, ["validate", join(FIXTURES, "invalid-schema.yaml"), "--json"]);
    expect(currentExitCode()).toBe(1);
    const report = h.json[0] as { ok: boolean; issues: Array<{ code: string }> };
    expect(report.ok).toBe(false);
    expect(report.issues.map((issue) => issue.code)).toContain("duplicate-layer-id");
  });

  it("validate without a path is usage error exit 2", async () => {
    const h = makeHarness();
    await run(h.deps, ["validate"]);
    expect(currentExitCode()).toBe(2);
    expect(h.failures).toHaveLength(1);
  });

  it("validate a missing file is IO error exit 2", async () => {
    const h = makeHarness();
    await run(h.deps, ["validate", join(FIXTURES, "does-not-exist.yaml")]);
    expect(currentExitCode()).toBe(2);
    expect(h.failures).toHaveLength(1);
  });

  it("describe without a manifest is inactive and exits 0", async () => {
    const h = makeHarness({
      manifestExists: () => false,
      defaultManifestPath: () => ".mma/build.yaml",
    });
    await run(h.deps, ["describe", "--json"]);
    expect(currentExitCode()).toBe(0);
    const view = h.json[0] as { active: boolean; layers: unknown[] };
    expect(view.active).toBe(false);
    expect(view.layers).toEqual([]);
  });

  it("describe an active manifest never prints values or secret refs", async () => {
    const h = makeHarness();
    await run(h.deps, ["describe", "--json"]);
    expect(currentExitCode()).toBe(0);
    const dump = JSON.stringify(h.json[0]);
    expect(dump).toContain("enterprise-pilot");
    expect(dump).not.toContain("CORP_API_KEY");
    expect(dump).not.toContain('"values"');
  });

  it("describe an invalid manifest exits 1", async () => {
    const h = makeHarness({ defaultManifestPath: () => join(FIXTURES, "unknown-refs.yaml") });
    await run(h.deps, ["describe", "--json"]);
    expect(currentExitCode()).toBe(1);
    const view = h.json[0] as { active: boolean; issues: unknown[] };
    expect(view.active).toBe(false);
    expect(view.issues.length).toBeGreaterThan(0);
  });
});
