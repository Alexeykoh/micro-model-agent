import { describe, expect, it } from "vitest";
import {
  buildHarnessViewLive,
  serializeHarnessView,
  sha256Short,
  type LiveHarnessDeps,
} from "../../src/modules/harness";

const TS = "2026-12-01T18:20:11.000Z";

function deps(overrides: Partial<LiveHarnessDeps> = {}): LiveHarnessDeps {
  return {
    ts: TS,
    provider: "openai-compat",
    system: {
      text: "core identity\r\n\r\nskills catalog",
      tokenCount: 50,
      budget: 1000,
      blocks: [
        { label: "core: system", priority: "critical", tokens: 10, included: true },
        { label: "skills: catalog", priority: "normal", tokens: 40, included: true },
      ],
    },
    tools: [
      { name: "write", description: "Write a file", parameters: { b: 1, a: 2 } },
      { name: "read", description: "Read a file" },
    ],
    skills: [{ name: "zeta" }, { name: "alpha" }],
    memory: {
      preferences: { style: "short", locale: "ru" },
      files: [
        { name: "facts", bytes: 120 },
        { name: "errors", bytes: 10 },
      ],
    },
    params: { model: "qwen3.5-9b", stream: true, maxTokens: 512 },
    config: {
      provider: "openai-compat",
      model: "qwen3.5-9b",
      contextWindow: 131072,
      promptProfile: "auto",
      defaultTags: ["z", "a", "a"],
      alwaysOn: ["plan"],
    },
    ...overrides,
  };
}

describe("harness live view: контракт §3 (H18.2)", () => {
  it("schema, source и полное покрытие", () => {
    const view = buildHarnessViewLive(deps());
    expect(view.schema).toBe("mma.harness/1");
    expect(view.source).toEqual({
      kind: "live",
      ts: TS,
      provider: "openai-compat",
    });
    expect(view.coverage).toEqual({
      system: "full",
      blocks: "full",
      tools: "full",
      skills: "full",
      memory: "full",
      config: "full",
    });
    expect(view.warnings).toEqual([]);
  });

  it("system: текст, хэш, токены/бюджет и блоки из getSystemPromptInfo", () => {
    const view = buildHarnessViewLive(deps());
    expect(view.system.text).toBe("core identity\n\nskills catalog");
    expect(view.system.chars).toBe("core identity\n\nskills catalog".length);
    expect(view.system.sha256).toBe(sha256Short("core identity\n\nskills catalog"));
    expect(view.system.clipped).toBe(false);
    expect(view.system.tokens).toBe(50);
    expect(view.system.budget).toBe(1000);
    expect(view.system.blocks?.map((block) => block.label)).toEqual([
      "core: system",
      "skills: catalog",
    ]);
  });

  it("tools: сортировка и корреляторы схемы как в llm_request", () => {
    const view = buildHarnessViewLive(deps());
    expect(view.tools.map((tool) => tool.name)).toEqual(["read", "write"]);
    expect(view.tools[1]).toMatchObject({
      description: "Write a file",
      parametersSha256: sha256Short('{"b":1,"a":2}'),
      parametersChars: '{"b":1,"a":2}'.length,
    });
    expect(view.tools[0].parametersSha256).toBeUndefined();
  });

  it("skills: available и имена, без тел", () => {
    const view = buildHarnessViewLive(deps());
    expect(view.skills).toEqual({ available: 2, names: ["alpha", "zeta"] });
  });

  it("memory: число преференсов и размеры файлов", () => {
    const view = buildHarnessViewLive(deps());
    expect(view.memory).toEqual({
      preferences: 2,
      files: [
        { name: "errors", bytes: 10 },
        { name: "facts", bytes: 120 },
      ],
    });
  });

  it("config: срез с нормализованными тегами, params отдельно", () => {
    const view = buildHarnessViewLive(deps());
    expect(view.config).toEqual({
      provider: "openai-compat",
      model: "qwen3.5-9b",
      contextWindow: 131072,
      promptProfile: "auto",
      defaultTags: ["a", "z"],
      alwaysOn: ["plan"],
    });
    expect(view.params).toEqual({ model: "qwen3.5-9b", stream: true, maxTokens: 512 });
  });

  it("не переданные зависимости → coverage none и отсутствующие секции", () => {
    const view = buildHarnessViewLive({ ts: TS, system: deps().system });
    expect(view.coverage).toEqual({
      system: "full",
      blocks: "full",
      tools: "none",
      skills: "none",
      memory: "none",
      config: "none",
    });
    expect(view.tools).toEqual([]);
    expect(view.skills).toBeUndefined();
    expect(view.memory).toBeUndefined();
    expect(view.config).toBeUndefined();
  });

  it("провайдер берётся из deps, иначе из config", () => {
    const view = buildHarnessViewLive(deps({ provider: undefined }));
    expect(view.source.provider).toBe("openai-compat");
  });

  it("побайтово стабилен на одной фикстуре и не зависит от CRLF", () => {
    const first = serializeHarnessView(buildHarnessViewLive(deps()));
    const second = serializeHarnessView(buildHarnessViewLive(deps()));
    expect(first).toBe(second);

    const lf = buildHarnessViewLive(
      deps({ system: { ...deps().system, text: "a\nb" } }),
    );
    const crlf = buildHarnessViewLive(
      deps({ system: { ...deps().system, text: "a\r\nb" } }),
    );
    expect(serializeHarnessView(lf)).toBe(serializeHarnessView(crlf));
  });

  it("ключи верхнего уровня сериализуются отсортированными", () => {
    const text = serializeHarnessView(buildHarnessViewLive(deps()));
    const firstKey = text.split("\n")[1].trim().split(":")[0];
    expect(firstKey).toBe('"config"');
  });
});
