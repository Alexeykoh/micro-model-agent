import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Command } from "commander";
import {
  buildHarnessViewFromSession,
  buildHarnessViewLive,
  sha256Short,
  type HarnessView,
} from "../../src/modules/harness";
import {
  buildHarnessCommands,
  type HarnessCommandDeps,
} from "../../src/cli/harness-commands";
import { HarnessSourceError } from "../../src/cli/harness-live";
import { currentExitCode, resetExitCode, setExitCode } from "../../src/cli/exit-code";
import { createProgram } from "../../src/cli/commands";
import { sessionNeededFor } from "../../src/cli/command-scope";
import { setLocale } from "../../src/i18n/index";

const TS = "2026-12-01T18:20:11.000Z";

function liveView(): HarnessView {
  return buildHarnessViewLive({
    ts: TS,
    provider: "openai-compat",
    system: {
      text: "core identity",
      tokenCount: 10,
      budget: 100,
      blocks: [{ label: "core: system", priority: "critical", tokens: 10, included: true }],
    },
    tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
    skills: [{ name: "alpha" }],
    memory: { preferences: { style: "short" }, files: [{ name: "facts", bytes: 10 }] },
    params: { model: "qwen3.5-9b", stream: true, maxTokens: 512 },
    config: { provider: "openai-compat", model: "qwen3.5-9b", contextWindow: 131072 },
  });
}

function sessionView(): HarnessView {
  const view = buildHarnessViewFromSession({ id: "ses_1", name: "one" }, [
    {
      type: "system",
      ts: TS,
      content: "core identity",
      chars: "core identity".length,
      sha256: sha256Short("core identity"),
    },
  ]);
  if (!view) throw new Error("fixture must build");
  return view;
}

interface Harness {
  json: unknown[];
  lines: string[];
  failures: string[];
  calls: string[];
  deps: HarnessCommandDeps;
}

function makeHarness(overrides: Partial<HarnessCommandDeps> = {}): Harness {
  const state: Harness = {
    json: [],
    lines: [],
    failures: [],
    calls: [],
    deps: {
      output: {
        line: (text) => state.lines.push(text),
        json: (value) => state.json.push(value),
      },
      fail: (message, code) => {
        state.failures.push(message);
        setExitCode(code ?? 1);
      },
      loadLive: async () => {
        state.calls.push("live");
        return liveView();
      },
      loadSession: async (token) => {
        state.calls.push(`session:${token}`);
        if (token === "missing") throw new HarnessSourceError("not_found", token);
        if (token === "dup") {
          throw new HarnessSourceError("ambiguous", token, ["ses_1", "ses_2"]);
        }
        return sessionView();
      },
    },
  };
  state.deps = { ...state.deps, ...overrides };
  return state;
}

async function run(deps: HarnessCommandDeps, argv: string[]): Promise<void> {
  const program = new Command();
  program.option("-j, --json");
  buildHarnessCommands(program, deps);
  await program.parseAsync(["node", "mma", "harness", ...argv]);
}

describe("mma harness: CLI-контракт §5.4/§6 (H18.3)", () => {
  beforeEach(() => {
    resetExitCode();
    setLocale("en");
  });
  afterEach(() => {
    resetExitCode();
    setLocale("en");
  });

  it("show без --session берёт live и печатает HarnessView как есть", async () => {
    const h = makeHarness();
    await run(h.deps, ["show", "--json"]);
    expect(h.calls).toEqual(["live"]);
    const value = h.json[0] as Record<string, unknown>;
    expect(Object.keys(value).sort()).toEqual([
      "config",
      "coverage",
      "memory",
      "params",
      "schema",
      "skills",
      "source",
      "system",
      "tools",
      "warnings",
    ]);
    expect(value.schema).toBe("mma.harness/1");
    expect((value.source as { kind: string }).kind).toBe("live");
    expect(currentExitCode()).toBe(0);
  });

  it("show --session резолвит id и печатает session-view", async () => {
    const h = makeHarness();
    await run(h.deps, ["show", "--session", "ses_1", "--json"]);
    expect(h.calls).toEqual(["session:ses_1"]);
    const value = h.json[0] as Record<string, unknown>;
    expect((value.source as { kind: string; sessionId: string }).kind).toBe("session");
    expect((value.source as { sessionId: string }).sessionId).toBe("ses_1");
    expect(currentExitCode()).toBe(0);
  });

  it("show human: строки без панелей и warning-глиф ◇ в конце", async () => {
    const h = makeHarness();
    await run(h.deps, ["show", "--session", "ses_1"]);
    expect(h.lines[0]).toContain("harness");
    expect(h.lines.join("\n")).toContain("skills");
    expect(h.lines.some((line) => line.includes("◇"))).toBe(true);
  });

  it("diff --json: ключи §5.4, изменения и exit 0 при любом diff", async () => {
    const h = makeHarness();
    await run(h.deps, ["diff", "live", "ses_1", "--json"]);
    expect(h.calls).toEqual(["live", "session:ses_1"]);
    const value = h.json[0] as Record<string, unknown>;
    expect(Object.keys(value).sort()).toEqual([
      "a",
      "b",
      "changes",
      "identical",
      "schema",
      "unknown",
    ]);
    expect(value.schema).toBe("mma.harnessDiff/1");
    expect(value.identical).toBe(false);
    expect((value.unknown as Array<{ path: string }>).map((entry) => entry.path)).toEqual(
      expect.arrayContaining(["skills", "memory"]),
    );
    expect(currentExitCode()).toBe(0);
  });

  it("diff identical: true и всё равно exit 0", async () => {
    const h = makeHarness();
    await run(h.deps, ["diff", "live", "live", "--json"]);
    const value = h.json[0] as { identical: boolean; changes: unknown[] };
    expect(value.identical).toBe(true);
    expect(value.changes).toEqual([]);
    expect(currentExitCode()).toBe(0);
  });

  it("неизвестный источник → exit 2 и сообщение, без JSON", async () => {
    const h = makeHarness();
    await run(h.deps, ["show", "--session", "missing", "--json"]);
    expect(h.json).toEqual([]);
    expect(h.failures).toEqual(["Unknown harness source: missing"]);
    expect(currentExitCode()).toBe(2);
  });

  it("неоднозначный префикс → exit 2 с кандидатами", async () => {
    const h = makeHarness();
    await run(h.deps, ["diff", "dup", "live", "--json"]);
    expect(h.json).toEqual([]);
    expect(h.failures[0]).toContain("ses_1, ses_2");
    expect(currentExitCode()).toBe(2);
  });

  it("mma harness — не сессионная команда: сессия не создаётся", async () => {
    const program = await createProgram();
    const names = new Set(program.commands.map((command) => command.name()));
    expect(names.has("harness")).toBe(true);
    expect(sessionNeededFor("harness", names)).toBe(false);
  });
});
