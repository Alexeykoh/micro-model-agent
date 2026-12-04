import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildHarnessViewFromSession,
  serializeHarnessView,
  sha256Short,
  type HarnessSessionMeta,
  type HarnessView,
} from "../../src/modules/harness";

const FIXTURE = join(import.meta.dir, "fixtures", "session-minimal.jsonl");
const META: HarnessSessionMeta = {
  id: "ses_test",
  name: "demo",
  model: "qwen3.5-9b",
  contextWindow: 131072,
};

/** Записи журнала так, как их отдаёт CLI (JSONL → массив). */
function entriesOf(text: string): unknown[] {
  const entries: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // Битые строки пропускает стор; тест ведёт себя так же.
    }
  }
  return entries;
}

function fixtureView(): HarnessView {
  const view = buildHarnessViewFromSession(META, entriesOf(readFileSync(FIXTURE, "utf-8")));
  if (!view) throw new Error("fixture must produce a view");
  return view;
}

describe("harness session view: контракт §3 (H18.2)", () => {
  it("schema, source и последний llm_request", () => {
    const view = fixtureView();
    expect(view.schema).toBe("mma.harness/1");
    expect(view.source).toMatchObject({
      kind: "session",
      sessionId: "ses_test",
      name: "demo",
      requestId: "req_last",
      ts: "2026-11-30T10:00:05.000Z",
    });
    // Второй (последний) снимок побеждает.
    expect(view.system.text).toBe("LAST SYSTEM\nline two");
    expect(view.system.text).not.toContain("FIRST");
  });

  it("system: хэш/длины из снимка, клип честный", () => {
    const view = fixtureView();
    expect(view.system.sha256).toBe("aaaaaaaaaaaaaaaa");
    expect(view.system.chars).toBe(21);
    expect(view.system.clipped).toBe(false);
    expect(view.coverage.system).toBe("full");
  });

  it("blocks и токены — из предшествующего context, не из последующего", () => {
    const view = fixtureView();
    expect(view.coverage.blocks).toBe("full");
    expect(view.system.blocks?.map((block) => block.label)).toEqual([
      "core: system",
      "agents-md: instructions",
      "core: locked tool catalog",
    ]);
    expect(view.system.tokens).toBe(1834);
    expect(view.system.budget).toBe(13107);
    expect(view.warnings.some((warning) => warning.code === "no_blocks")).toBe(false);
  });

  it("tools и params — из снимка, тулы стабильно отсортированы", () => {
    const view = fixtureView();
    expect(view.coverage.tools).toBe("full");
    expect(view.tools.map((tool) => tool.name)).toEqual(["bash", "read_file"]);
    expect(view.tools[1]).toMatchObject({
      description: "Read a file",
      parametersSha256: "cccccccccccccccc",
      parametersChars: 120,
    });
    expect(view.params).toEqual({
      model: "qwen3.5-9b",
      stream: true,
      maxTokens: 512,
      temperature: 0.2,
    });
  });

  it("skills/memory не пишутся в лог: coverage none и warning", () => {
    const view = fixtureView();
    expect(view.coverage.skills).toBe("none");
    expect(view.coverage.memory).toBe("none");
    expect(view.skills).toBeUndefined();
    expect(view.memory).toBeUndefined();
    const codes = view.warnings.map((warning) => warning.code);
    expect(codes).toContain("skills_not_logged");
    expect(codes).toContain("memory_not_logged");
  });

  it("config — partial из meta/окружения", () => {
    const view = fixtureView();
    expect(view.coverage.config).toBe("partial");
    expect(view.config).toEqual({ model: "qwen3.5-9b", contextWindow: 131072 });
    // Реальный session_start.environment.provider не несёт `type` — не выдумываем.
    expect(view.source.provider).toBeUndefined();
  });

  it("llm_request после субагента → warning request_may_be_subagent", () => {
    const codes = fixtureView().warnings.map((warning) => warning.code);
    expect(codes).toContain("request_may_be_subagent");
    // Предупреждения нормализованы: стабильный порядок кодов.
    expect(codes).toEqual([...codes].sort());
  });

  it("побайтово стабилен на одной фикстуре", () => {
    const first = serializeHarnessView(fixtureView());
    const second = serializeHarnessView(fixtureView());
    expect(first).toBe(second);
  });
});

describe("harness session view: клип system (§4.3)", () => {
  const clippedEntries = (systemSha: string): unknown[] => [
    {
      ts: "2026-11-30T10:00:00.000Z",
      type: "system",
      content: "full\nsystem",
      chars: 11,
      sha256: "deadbeefdeadbeef",
    },
    {
      ts: "2026-11-30T10:00:01.000Z",
      type: "llm_request",
      llmRequest: {
        ts: "2026-11-30T10:00:01.000Z",
        requestId: "req_clip",
        model: "m",
        stream: false,
        params: {},
        system: "clipped…",
        systemClipped: true,
        systemChars: 11,
        systemSha256: systemSha,
        tools: [],
      },
    },
  ];

  it("совпал sha256 — полный текст из system-события, клип снят", () => {
    const view = buildHarnessViewFromSession(META, clippedEntries("deadbeefdeadbeef"));
    expect(view?.system.sha256).toBe("deadbeefdeadbeef");
    expect(view?.system.text).toBe("full\nsystem");
    expect(view?.system.clipped).toBe(false);
    expect(view?.warnings.map((warning) => warning.code)).not.toContain("system_clipped");
  });

  it("sha256 не совпал — text отсутствует, clipped true и warning", () => {
    const view = buildHarnessViewFromSession(META, clippedEntries("0123456789abcdef"));
    expect(view?.system.sha256).toBe("0123456789abcdef");
    expect(view?.system.text).toBeUndefined();
    expect(view?.system.clipped).toBe(true);
    expect(view?.warnings.map((warning) => warning.code)).toContain("system_clipped");
  });
});

describe("harness session view: fallback без llm_request (§4.3)", () => {
  const entries: unknown[] = [
    {
      ts: "2026-11-30T09:00:00.000Z",
      type: "session_start",
      environment: { provider: { type: "openai-compat", model: "legacy-model" } },
    },
    {
      ts: "2026-11-30T09:00:01.000Z",
      type: "context",
      systemTokens: 900,
      systemBudget: 3000,
      blocks: [{ label: "core: system", priority: "critical", tokens: 900, included: true }],
    },
    {
      ts: "2026-11-30T09:00:02.000Z",
      type: "system",
      content: "old system",
      chars: 10,
      sha256: "1234567890abcdef",
    },
    { ts: "2026-11-30T09:00:03.000Z", type: "tool_defs", toolNames: ["write", "bash"] },
  ];

  it("system из последнего system-события, tools только именами", () => {
    const view = buildHarnessViewFromSession(META, entries);
    expect(view).not.toBeNull();
    if (!view) return;
    expect(view.coverage.system).toBe("partial");
    expect(view.system.text).toBe("old system");
    expect(view.system.sha256).toBe("1234567890abcdef");
    expect(view.system.clipped).toBe(false);
    expect(view.coverage.tools).toBe("names");
    expect(view.tools.map((tool) => tool.name)).toEqual(["bash", "write"]);
    expect(view.tools[0].parametersSha256).toBeUndefined();
    expect(view.params).toBeUndefined();
    expect(view.source.requestId).toBeUndefined();
    expect(view.source.ts).toBe("2026-11-30T09:00:02.000Z");
    const codes = view.warnings.map((warning) => warning.code);
    expect(codes).toContain("no_llm_request");
    expect(codes).not.toContain("no_blocks");
    expect(view.coverage.blocks).toBe("full");
  });

  it("provider берётся из session_start.environment.provider.type, config partial", () => {
    const view = buildHarnessViewFromSession(META, entries);
    expect(view?.source.provider).toBe("openai-compat");
    expect(view?.config).toMatchObject({ provider: "openai-compat", model: "qwen3.5-9b" });
    expect(view?.coverage.config).toBe("partial");
  });

  it("нет ни снимка, ни system-события → null, а не пустой view", () => {
    expect(buildHarnessViewFromSession(META, [])).toBeNull();
    expect(
      buildHarnessViewFromSession(META, [{ ts: "t", type: "user", content: "hi" }]),
    ).toBeNull();
  });
});

describe("harness session view: выбор основного вызова", () => {
  function request(requestId: string, tools: unknown[], systemChars: number, purpose?: string) {
    return {
      ts: "2026-11-30T10:00:00.000Z",
      type: "llm_request",
      llmRequest: {
        ts: "2026-11-30T10:00:00.000Z",
        requestId,
        model: "m",
        stream: false,
        params: {},
        ...(purpose ? { purpose } : {}),
        system: `system ${requestId}`,
        systemChars,
        systemSha256: sha256Short(`system ${requestId}`),
        messages: [],
        tools,
      },
    };
  }

  it("служебный запрос (title/critic) без тулов после основного не подменяет harness", () => {
    const view = buildHarnessViewFromSession(META, [
      request("req_title", [], 0),
      request("req_main", [{ name: "read_file" }], 5000),
      request("req_critic", [], 2314),
    ]);
    expect(view?.source.requestId).toBe("req_main");
    expect(view?.system.chars).toBe(5000);
    expect(view?.tools.map((tool) => tool.name)).toEqual(["read_file"]);
  });

  it("если тулов нет ни у одного запроса — берётся самый длинный system", () => {
    const view = buildHarnessViewFromSession(META, [
      request("req_title", [], 0),
      request("req_main", [], 5000),
      request("req_critic", [], 2314),
    ]);
    expect(view?.source.requestId).toBe("req_main");
    expect(view?.system.chars).toBe(5000);
  });

  it("purpose:agent побеждает последующие title/critic", () => {
    const view = buildHarnessViewFromSession(META, [
      request("req_main", [{ name: "read_file" }], 5000, "agent"),
      request("req_title", [], 0, "title"),
      request("req_critic", [], 2314, "critic"),
    ]);
    expect(view?.source.requestId).toBe("req_main");
    expect(view?.system.chars).toBe(5000);
  });

  it("purpose:agent важнее эвристики: более поздний снимок без маркера не побеждает", () => {
    const view = buildHarnessViewFromSession(META, [
      request("req_main", [{ name: "read_file" }], 500, "agent"),
      request("req_legacy", [{ name: "bash" }], 9000),
    ]);
    expect(view?.source.requestId).toBe("req_main");
    expect(view?.tools.map((tool) => tool.name)).toEqual(["read_file"]);
  });

  it("два agent-снимка — побеждает последний из них", () => {
    const view = buildHarnessViewFromSession(META, [
      request("req_agent_1", [{ name: "read_file" }], 5000, "agent"),
      request("req_agent_2", [{ name: "bash" }], 5100, "agent"),
      request("req_title", [], 0, "title"),
    ]);
    expect(view?.source.requestId).toBe("req_agent_2");
  });

  it("только служебные маркеры — деградация на старую эвристику", () => {
    const view = buildHarnessViewFromSession(META, [
      request("req_title", [], 0, "title"),
      request("req_critic", [{ name: "read_file" }], 2314, "critic"),
    ]);
    expect(view?.source.requestId).toBe("req_critic");
  });
});

describe("harness session view: деградация §7", () => {
  it("нет предшествующего context.blocks → blocks null, coverage none, warning", () => {
    const view = buildHarnessViewFromSession(META, [
      {
        ts: "2026-11-30T10:00:00.000Z",
        type: "llm_request",
        llmRequest: {
          ts: "2026-11-30T10:00:00.000Z",
          requestId: "req_no_blocks",
          model: "m",
          stream: false,
          params: {},
          system: "x",
          systemChars: 1,
          systemSha256: sha256Short("x"),
          tools: [],
        },
      },
    ]);
    expect(view?.system.blocks).toBeNull();
    expect(view?.coverage.blocks).toBe("none");
    expect(view?.warnings.map((warning) => warning.code)).toContain("no_blocks");
  });
});
