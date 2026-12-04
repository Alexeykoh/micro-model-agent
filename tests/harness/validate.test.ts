import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Command } from "commander";
import {
  validateHarness,
  type HarnessValidateInput,
  type ValidateSkillInput,
} from "../../src/modules/harness";
import {
  buildHarnessCommands,
  type HarnessCommandDeps,
} from "../../src/cli/harness-commands";
import { currentExitCode, resetExitCode } from "../../src/cli/exit-code";
import { setLocale } from "../../src/i18n/index";

const AGENTS_PATH = "/proj/AGENTS.md";
const GUIDE_PATH = "/proj/docs/guide.md";

function skill(overrides: Partial<ValidateSkillInput> = {}): ValidateSkillInput {
  return {
    name: "alpha",
    dirName: "alpha",
    sourcePath: "/proj/skills/alpha/SKILL.md",
    description: "Alpha skill",
    keywords: ["alpha"],
    chars: 10,
    content: "# Alpha\n\nSee [guide](../../docs/guide.md).",
    ...overrides,
  };
}

function passInput(overrides: Partial<HarnessValidateInput> = {}): HarnessValidateInput {
  return {
    system: {
      text: "core identity",
      tokenCount: 10,
      budget: 100,
      blocks: [
        { label: "core: system", tokens: 10, included: true, essential: true },
        { label: "agents-md: instructions", tokens: 10, included: true, priority: "high" },
      ],
    },
    tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
    skills: { health: { status: "ok" }, items: [skill()] },
    agentsMd: { files: [{ path: AGENTS_PATH, content: "# Rules\n\n[guide](./docs/guide.md)" }] },
    memory: [
      { name: "facts", path: "/proj/memory/facts.md", chars: 10, readable: true, content: "- fact" },
    ],
    config: {
      provider: "lmstudio",
      model: "qwen3.5-9b",
      keys: [
        { key: "model", value: "qwen3.5-9b", required: true },
        { key: "contextWindow", value: 131072, required: true },
        { key: "tools.defaultTags", value: ["file"], required: false },
      ],
    },
    baseDir: "/proj",
    ...overrides,
  };
}

function files(paths: string[]): (path: string) => boolean {
  const normalized = paths.map((path) => path.replace(/\\/g, "/"));
  return (path) => {
    const candidate = path.replace(/\\/g, "/");
    return normalized.some((expected) => candidate === expected || candidate.endsWith(expected));
  };
}

const EXISTING = files([GUIDE_PATH]);

/** CLI идёт через настоящий FS: источники без ссылок, чтобы /proj был валиден. */
function cliPassInput(): HarnessValidateInput {
  return passInput({
    skills: { health: { status: "ok" }, items: [skill({ content: "# Alpha" })] },
    agentsMd: { files: [{ path: AGENTS_PATH, content: "# Rules" }] },
  });
}

function status(report: ReturnType<typeof validateHarness>, id: string): string | undefined {
  return report.checks.find((check) => check.id === id)?.status;
}

describe("harness validate: проверки §8 (H18.4)", () => {
  it("чистые источники → ok, все проверки pass, summary заполнен", () => {
    const report = validateHarness(passInput(), { fileExists: EXISTING });
    expect(report.schema).toBe("mma.harnessValidate/1");
    expect(report.ok).toBe(true);
    expect(report.problems).toEqual([]);
    expect(report.summary).toEqual({ pass: report.checks.length, warn: 0, fail: 0 });
    expect(report.checks.map((check) => check.id)).toEqual(
      expect.arrayContaining([
        "config.loads",
        "system.builds",
        "blocks.essential",
        "tools.unique",
        "skills.metadata",
        "agents-md.budget",
        "memory.cap",
      ]),
    );
  });

  it("обязательный кейс: скилл без description → fail и проблема с fix", () => {
    const report = validateHarness(
      passInput({ skills: { health: { status: "ok" }, items: [skill({ description: "" })] } }),
      { fileExists: EXISTING },
    );
    expect(report.ok).toBe(false);
    expect(status(report, "skills.metadata")).toBe("fail");
    const problem = report.problems.find((entry) => entry.rule === "skills.metadata");
    expect(problem).toMatchObject({
      file: "/proj/skills/alpha/SKILL.md",
      message: "alpha: description missing",
    });
    expect(problem?.fix).toBeTruthy();
  });

  it("обязательный кейс: AGENTS.md сверх always-on бюджета → fail", () => {
    const input = passInput();
    input.agentsMd = { files: [{ path: AGENTS_PATH, content: "word ".repeat(500) }] };
    input.system = { text: "core identity", tokenCount: 10, budget: 10 };
    const report = validateHarness(input, { fileExists: EXISTING });
    expect(report.ok).toBe(false);
    expect(status(report, "agents-md.budget")).toBe("fail");
    expect(report.problems.some((entry) => entry.rule === "agents-md.budget")).toBe(true);
  });

  it("обязательный кейс: битая ссылка в скилле → fail с file:line", () => {
    const report = validateHarness(
      passInput({
        skills: {
          health: { status: "ok" },
          items: [skill({ content: "# Alpha\n\n[gone](./missing.md)" })],
        },
      }),
      { fileExists: EXISTING },
    );
    expect(report.ok).toBe(false);
    expect(status(report, "skills.links")).toBe("fail");
    const problem = report.problems.find((entry) => entry.rule === "skills.links");
    expect(problem?.file).toBe("/proj/skills/alpha/SKILL.md");
    expect(problem?.line).toBe(3);
    expect(problem?.message).toContain("./missing.md");
  });

  it("ссылки внутри fenced code — примеры, а не битые ссылки", () => {
    const report = validateHarness(
      passInput({
        agentsMd: {
          files: [
            {
              path: AGENTS_PATH,
              content: "# Rules\n\n```markdown\n[example](./nowhere.md)\n```\n",
            },
          ],
        },
      }),
      { fileExists: EXISTING },
    );
    expect(status(report, "agents-md.links")).toBe("pass");
    expect(report.ok).toBe(true);
  });

  it("несовпадение имени с каталогом — warn, дубль в источнике — fail", () => {
    const mismatch = validateHarness(
      passInput({
        skills: {
          health: { status: "ok" },
          items: [skill({ name: "other", dirName: "alpha" })],
        },
      }),
      { fileExists: EXISTING },
    );
    expect(mismatch.ok).toBe(true);
    expect(status(mismatch, "skills.name_mismatch")).toBe("warn");
  });

  it("неточный источник даёт warn, а не выдуманный pass", () => {
    const report = validateHarness(
      passInput({ skills: { items: [skill()] }, agentsMd: undefined, memory: undefined }),
      { fileExists: EXISTING },
    );
    expect(report.ok).toBe(true);
    expect(status(report, "skills.loader")).toBe("warn");
    expect(status(report, "agents-md.missing")).toBe("warn");
    expect(status(report, "memory.cap")).toBe("warn");
    expect(report.summary.warn).toBeGreaterThan(0);
  });

  it("нечитаемый файл памяти → warn, но ok; cap памяти → fail", () => {
    const warn = validateHarness(
      passInput({
        memory: [{ name: "facts", path: "/proj/memory/facts.md", chars: 0, readable: false, cause: "EACCES" }],
      }),
      { fileExists: EXISTING },
    );
    expect(warn.ok).toBe(true);
    expect(status(warn, "memory.readable")).toBe("warn");

    const fail = validateHarness(
      passInput({
        memory: [{ name: "facts", path: "/proj/memory/facts.md", chars: 99_000, readable: true }],
      }),
      { fileExists: EXISTING },
    );
    expect(fail.ok).toBe(false);
    expect(status(fail, "memory.cap")).toBe("fail");
  });

  it("секрет в AGENTS.md и памяти → fail", () => {
    const report = validateHarness(
      passInput({
        agentsMd: {
          files: [{ path: AGENTS_PATH, content: "token: sk-abcdefghijklmnopqrstuvwxyz012345" }],
        },
        memory: [
          {
            name: "facts",
            path: "/proj/memory/facts.md",
            chars: 40,
            readable: true,
            content: "key pxt_abcdef1234567890",
          },
        ],
      }),
      { fileExists: EXISTING },
    );
    expect(report.ok).toBe(false);
    expect(status(report, "agents-md.secrets")).toBe("fail");
    expect(status(report, "memory.secrets")).toBe("fail");
  });

  it("дубль имени скилла в одном источнике → fail; меж источников → warn", () => {
    const same = validateHarness(
      passInput({
        skills: {
          health: { status: "ok" },
          items: [skill(), skill({ sourcePath: "/proj/skills/alpha2/SKILL.md" })],
        },
      }),
      { fileExists: EXISTING },
    );
    expect(same.ok).toBe(false);
    expect(status(same, "skills.names")).toBe("fail");

    const overridden = validateHarness(
      passInput({
        skills: {
          health: { status: "ok" },
          items: [skill({ kind: "builtin" }), skill({ kind: "project" })],
        },
      }),
      { fileExists: EXISTING },
    );
    expect(overridden.ok).toBe(true);
    expect(status(overridden, "skills.names")).toBe("warn");
  });
});

interface CliHarness {
  json: unknown[];
  lines: string[];
  failures: string[];
  codes: number[];
  deps: HarnessCommandDeps;
}

function makeCli(input: () => Promise<HarnessValidateInput>): CliHarness {
  const state: CliHarness = {
    json: [],
    lines: [],
    failures: [],
    codes: [],
    deps: {
      output: {
        line: (text) => state.lines.push(text),
        json: (value) => state.json.push(value),
      },
      fail: (message, code) => {
        state.failures.push(message);
        state.codes.push(code ?? 1);
      },
      loadLive: async () => {
        throw new Error("not used");
      },
      loadSession: async () => {
        throw new Error("not used");
      },
      loadValidateInput: input,
      setExitCode: (code) => state.codes.push(code),
    },
  };
  return state;
}

async function run(deps: HarnessCommandDeps, argv: string[]): Promise<void> {
  const program = new Command();
  program.option("-j, --json");
  buildHarnessCommands(program, deps);
  await program.parseAsync(["node", "mma", "harness", ...argv]);
}

describe("mma harness validate: CLI §5.3/§5.4/§6", () => {
  beforeEach(() => {
    resetExitCode();
    setLocale("en");
  });
  afterEach(() => {
    resetExitCode();
    setLocale("en");
  });

  it("pass → JSON-контракт и exit 0", async () => {
    const cli = makeCli(async () => cliPassInput());
    await run(cli.deps, ["validate", "--json"]);
    const value = cli.json[0] as Record<string, unknown>;
    expect(value.schema).toBe("mma.harnessValidate/1");
    expect(value.ok).toBe(true);
    expect(value.summary).toEqual({ pass: 24, warn: 0, fail: 0 });
    expect(Array.isArray(value.checks)).toBe(true);
    expect(value.problems).toEqual([]);
    expect(cli.codes).toEqual([0]);
    expect(cli.failures).toEqual([]);
  });

  it("fail → отчёт в stdout, код 1 через setExitCode, без fail()", async () => {
    const cli = makeCli(async () =>
      passInput({
        skills: { health: { status: "ok" }, items: [skill({ description: "", content: "# Alpha" })] },
        agentsMd: { files: [{ path: AGENTS_PATH, content: "# Rules" }] },
      }),
    );
    await run(cli.deps, ["validate", "--json"]);
    expect((cli.json[0] as { ok: boolean }).ok).toBe(false);
    expect(cli.codes).toEqual([1]);
    expect(cli.failures).toEqual([]);
  });

  it("human: file:line — проблема — как починить и итог", async () => {
    const cli = makeCli(async () =>
      passInput({
        skills: { health: { status: "ok" }, items: [skill({ content: "# Alpha" })] },
        agentsMd: { files: [{ path: AGENTS_PATH, content: "[gone](./missing.md)" }] },
      }),
    );
    await run(cli.deps, ["validate"]);
    const text = cli.lines.join("\n");
    expect(cli.lines[0]).toContain("harness validate");
    expect(text).toContain("fail  agents-md.links");
    expect(text).toContain(
      `${AGENTS_PATH}:1 — link target not found: ./missing.md — create the file or fix the link`,
    );
    expect(text).toContain("result: 1 failed");
    expect(cli.codes).toEqual([1]);
  });

  it("IO/usage → fail(msg, 2), отчёт не печатается", async () => {
    const cli = makeCli(async () => {
      throw new Error("config exploded");
    });
    await run(cli.deps, ["validate", "--json"]);
    expect(cli.json).toEqual([]);
    expect(cli.failures[0]).toContain("config exploded");
    expect(cli.codes).toEqual([2]);
  });

  it("глобальный exit code выставляется, когда deps не подменяет setExitCode", async () => {
    const cli = makeCli(async () => ({
      ...cliPassInput(),
      tools: [{ name: "read", description: "", parameters: undefined }],
    }));
    const { setExitCode: _ignored, ...deps } = cli.deps;
    void _ignored;
    await run(deps, ["validate", "--json"]);
    expect(currentExitCode()).toBe(0);
    expect(cli.json).toHaveLength(1);
  });
});
