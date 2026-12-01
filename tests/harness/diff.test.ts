import { describe, expect, it } from "vitest";
import {
  buildHarnessViewFromSession,
  buildHarnessViewLive,
  diffHarnessViews,
  sha256Short,
  type HarnessView,
  type LiveHarnessDeps,
} from "../../src/modules/harness";

const TS = "2026-12-01T18:20:11.000Z";

function live(overrides: Partial<LiveHarnessDeps> = {}): HarnessView {
  return buildHarnessViewLive({
    ts: TS,
    provider: "openai-compat",
    system: {
      text: "core identity",
      tokenCount: 10,
      budget: 100,
      blocks: [
        { label: "core: system", priority: "critical", tokens: 10, included: true },
      ],
    },
    tools: [{ name: "read", description: "Read a file", parameters: { type: "object" } }],
    skills: [{ name: "alpha" }],
    memory: { preferences: { style: "short" }, files: [{ name: "facts", bytes: 10 }] },
    params: { model: "qwen3.5-9b", stream: true },
    config: { provider: "openai-compat", model: "qwen3.5-9b", contextWindow: 131072 },
    ...overrides,
  });
}

/** Сессия с настоящим `llm_request`: skills/memory в лог не пишутся. */
function session(overrides: Record<string, unknown> = {}): HarnessView {
  const snapshot = {
    ts: TS,
    requestId: "req_1",
    model: "qwen3.5-9b",
    stream: true,
    params: { maxTokens: 512 },
    system: "core identity",
    systemChars: "core identity".length,
    tools: [{ name: "read", description: "Read a file", parametersSha256: sha256Short("{}") }],
    ...overrides,
  };
  const view = buildHarnessViewFromSession({ id: "ses_1", name: "one" }, [
    {
      type: "session_start",
      ts: TS,
      environment: { provider: { type: "openai-compat", model: "qwen3.5-9b" } },
    },
    {
      type: "context",
      ts: TS,
      systemTokens: 10,
      systemBudget: 100,
      blocks: [{ label: "core: system", priority: "critical", tokens: 10, included: true }],
    },
    { type: "llm_request", ts: TS, llmRequest: snapshot },
  ]);
  if (!view) throw new Error("fixture must build");
  return view;
}

describe("diffHarnessViews: контракт §5.2/§5.4 (H18.3)", () => {
  it("identical для одинаковых представлений", () => {
    const diff = diffHarnessViews(live(), live());
    expect(diff.schema).toBe("mma.harnessDiff/1");
    expect(diff.identical).toBe(true);
    expect(diff.changes).toEqual([]);
    expect(diff.unknown).toEqual([]);
    expect(diff.a).toMatchObject({ kind: "live", ts: TS });
  });

  it("system: sha256 и дельта chars", () => {
    const b = live({
      system: { text: "core identity v2", tokenCount: 12, budget: 100, blocks: [] },
    });
    const diff = diffHarnessViews(live(), b);
    const sha = diff.changes.find((change) => change.path === "system.sha256");
    const chars = diff.changes.find((change) => change.path === "system.chars");
    expect(sha?.kind).toBe("changed");
    expect(chars).toMatchObject({
      kind: "changed",
      before: "core identity".length,
      after: "core identity v2".length,
    });
    expect(diff.identical).toBe(false);
  });

  it("блоки: добавленный, удалённый и изменённый", () => {
    const a = live({
      system: {
        text: "x",
        tokenCount: 1,
        budget: 100,
        blocks: [
          { label: "keep", priority: "high", tokens: 10, included: true },
          { label: "gone", priority: "low", tokens: 5, included: false },
        ],
      },
    });
    const b = live({
      system: {
        text: "x",
        tokenCount: 1,
        budget: 100,
        blocks: [
          { label: "keep", priority: "high", tokens: 15, included: true },
          { label: "new", priority: "normal", tokens: 7, included: true },
        ],
      },
    });
    const diff = diffHarnessViews(a, b);
    expect(diff.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "blocks.keep", kind: "changed" }),
        expect.objectContaining({ path: "blocks.gone", kind: "removed" }),
        expect.objectContaining({ path: "blocks.new", kind: "added" }),
      ]),
    );
  });

  it("тулы: изменённое описание и схема", () => {
    const a = live({
      tools: [{ name: "read", description: "old", parameters: { a: 1 } }],
    });
    const b = live({
      tools: [{ name: "read", description: "new", parameters: { a: 2, b: 3 } }],
    });
    const diff = diffHarnessViews(a, b);
    expect(diff.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "tools.read.description", kind: "changed" }),
        expect.objectContaining({ path: "tools.read.parametersSha256", kind: "changed" }),
      ]),
    );
  });

  it("тулы: удалённый и добавленный", () => {
    const removed = diffHarnessViews(
      live({ tools: [{ name: "read" }, { name: "write" }] }),
      live({ tools: [{ name: "read" }] }),
    );
    expect(removed.changes).toContainEqual(
      expect.objectContaining({ path: "tools.write", kind: "removed" }),
    );

    const added = diffHarnessViews(
      live({ tools: [{ name: "read" }] }),
      live({ tools: [{ name: "read" }, { name: "write" }] }),
    );
    expect(added.changes).toContainEqual(
      expect.objectContaining({ path: "tools.write", kind: "added" }),
    );
  });

  it("skills/memory без покрытия попадают в unknown, а не в изменения", () => {
    const diff = diffHarnessViews(live(), session());
    expect(diff.unknown).toEqual(
      expect.arrayContaining([
        { path: "skills", a: "full", b: "none" },
        { path: "memory", a: "full", b: "none" },
      ]),
    );
    expect(diff.changes.some((change) => change.path.startsWith("skills"))).toBe(false);
    expect(diff.changes.some((change) => change.path.startsWith("memory"))).toBe(false);
  });

  it("блоки без покрытия → unknown blocks, diff не сравнивает", () => {
    const noBlocks = session({ tools: [] });
    const diff = diffHarnessViews(live(), noBlocks);
    // В фикстуре context есть blocks, поэтому здесь проверяем обратный случай.
    expect(diff.unknown.some((entry) => entry.path === "blocks")).toBe(false);

    const without = buildHarnessViewFromSession({ id: "ses_2" }, [
      {
        type: "llm_request",
        ts: TS,
        llmRequest: { ts: TS, system: "x", systemChars: 1, tools: [] },
      },
    ]);
    if (!without) throw new Error("fixture must build");
    const diff2 = diffHarnessViews(live(), without);
    expect(diff2.unknown).toContainEqual({ path: "blocks", a: "full", b: "none" });
  });

  it("детерминированный порядок: system → blocks → tools → params → config", () => {
    const b = live({
      system: { text: "other", tokenCount: 9, budget: 100, blocks: [] },
      tools: [{ name: "read", description: "new", parameters: { a: 2 } }],
      params: { model: "other-model", stream: true },
      config: { provider: "openai-compat", model: "other-model", contextWindow: 65536 },
    });
    const paths = diffHarnessViews(live(), b).changes.map((change) => change.path);
    const firstOf = (prefix: string): number =>
      paths.findIndex((path) => path === prefix || path.startsWith(`${prefix}.`));
    expect(firstOf("system")).toBeLessThan(firstOf("tools"));
    expect(firstOf("tools")).toBeLessThan(firstOf("params"));
    expect(firstOf("params")).toBeLessThan(firstOf("config"));
  });
});
