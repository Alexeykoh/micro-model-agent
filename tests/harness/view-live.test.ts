import { describe, expect, it } from "vitest";
import { PromptBuilder } from "../../src/core/prompt-builder";
import {
  buildLiveHarnessView,
  harnessViewFromSnapshot,
  sha256Short,
  serializeHarnessView,
  type HarnessPromptBlockInput,
  type LiveHarnessDeps,
} from "../../src/modules/harness";

const FIXTURE_VIEW = harnessViewFromSnapshot({
  system: "session system",
  tools: [{ name: "bash", description: "run" }],
});

/** Существующий сборщик ядра, подключённый как зависимость (без импорта в модуле). */
function builder(budget: number) {
  return (blocks: readonly HarnessPromptBlockInput[]) => {
    const prompt = new PromptBuilder(budget);
    prompt.addBlocks([...blocks]);
    return prompt.build();
  };
}

const BLOCKS: HarnessPromptBlockInput[] = [
  {
    content: "core identity",
    source: "core",
    label: "model",
    priority: "critical",
    essential: true,
    estimatedTokens: 10,
  },
  {
    content: "skills catalog",
    source: "skills",
    label: "skills catalog",
    priority: "normal",
    essential: false,
    estimatedTokens: 20,
  },
  {
    content: "loaded skill body",
    source: "skills",
    label: "loaded skills",
    priority: "low",
    essential: false,
    estimatedTokens: 30,
    tail: true,
  },
];

function fullDeps(overrides: Partial<LiveHarnessDeps> = {}): LiveHarnessDeps {
  return {
    blocks: BLOCKS,
    buildPrompt: builder(1000),
    skills: [
      { name: "zeta", description: "Z skill", keywords: ["b", "a"], content: "12345" },
      { name: "alpha", description: "A skill", keywords: [] },
      // Дубль по имени: первое вхождение побеждает, второе не раздувает каталог.
      { name: "zeta", description: "shadow", keywords: ["x"], content: "1234567890" },
    ],
    memoryTail: "[Memory facts]:\r\n- one",
    config: {
      model: "qwen3.5-9b",
      contextWindow: 32768,
      systemFraction: 0.1,
      reserveFraction: 0.15,
      promptProfile: "auto",
      activeToolTags: ["z", "a", "a"],
    },
    tools: [
      { name: "write", description: "write a file", parameters: { b: 1, a: 2 } },
      { name: "read", description: "read a file" },
    ],
    ...overrides,
  };
}

describe("harness view: источник live (H18.2)", () => {
  it("отдаёт тот же тип, что и session, и не пишет в него лишнего", () => {
    const live = buildLiveHarnessView(fullDeps());
    expect(live.source).toBe("live");
    expect(Object.keys(live).sort()).toEqual(Object.keys(FIXTURE_VIEW).sort());
    expect(Object.keys(live.system).sort()).toEqual(Object.keys(FIXTURE_VIEW.system).sort());
    expect(live.missing).toEqual([]);
  });

  it("система собирается существующим PromptBuilder'ом и хешируется как снимок", () => {
    const live = buildLiveHarnessView(fullDeps());
    const expected = "core identity\n\nskills catalog\n\nloaded skill body";
    expect(live.system.text).toBe(expected);
    expect(live.system.chars).toBe(expected.length);
    expect(live.system.sha256).toBe(sha256Short(expected));
    expect(live.system.clipped).toBe(false);
    expect(live.truncated).toBe(false);
    expect(live.blocks.map((block) => block.included)).toEqual([true, true, true]);
  });

  it("бюджет PromptBuilder'а виден как excluded-блоки и truncated", () => {
    const live = buildLiveHarnessView(fullDeps({ buildPrompt: builder(25) }));
    // Порядок PromptBuilder: essential → non-essential (по приоритету) → tail.
    expect(live.blocks.map((block) => block.label)).toEqual([
      "core: model",
      "skills: skills catalog",
      "skills: loaded skills",
    ]);
    expect(live.blocks.map((block) => block.included)).toEqual([true, false, false]);
    expect(live.blocks[1].reason).toContain("budget");
    expect(live.truncated).toBe(true);
  });

  it("скиллы: дедуп по имени, сортировка по имени и ключам, size из тела", () => {
    const live = buildLiveHarnessView(fullDeps());
    expect(live.skills.map((skill) => skill.name)).toEqual(["alpha", "zeta"]);
    expect(live.skills[1]).toMatchObject({
      description: "Z skill",
      keywords: ["a", "b"],
      size: 5,
    });
  });

  it("память нормализует CRLF и считает символы", () => {
    const live = buildLiveHarnessView(fullDeps());
    expect(live.memory?.tail).toBe("[Memory facts]:\n- one");
    expect(live.memory?.chars).toBe("[Memory facts]:\n- one".length);
  });

  it("конфиг — только релевантный срез, теги стабильны", () => {
    const live = buildLiveHarnessView(fullDeps());
    expect(live.config).toEqual({
      model: "qwen3.5-9b",
      contextWindow: 32768,
      systemFraction: 0.1,
      reserveFraction: 0.15,
      promptProfile: "auto",
      activeToolTags: ["a", "z"],
    });
  });

  it("тулы: сортировка по имени, хеш схемы как у llm_request", () => {
    const live = buildLiveHarnessView(fullDeps());
    expect(live.tools.map((tool) => tool.name)).toEqual(["read", "write"]);
    const write = live.tools[1];
    expect(write.paramsSha256).toBe(sha256Short('{"b":1,"a":2}'));
    expect(write.paramsChars).toBe('{"b":1,"a":2}'.length);
    expect(live.tools[0].paramsSha256).toBeNull();
  });

  it("не переданные секции попадают в missing, а не в пустые значения", () => {
    const live = buildLiveHarnessView({ blocks: BLOCKS, buildPrompt: builder(1000) });
    expect(live.missing).toEqual(["tools", "skills", "memory", "config"]);
    expect(live.memory).toBeNull();
    expect(live.config).toBeNull();
    expect(live.skills).toEqual([]);
    expect(live.tools).toEqual([]);
  });

  it("побайтово стабилен на одной фикстуре", () => {
    const first = serializeHarnessView(buildLiveHarnessView(fullDeps()));
    const second = serializeHarnessView(buildLiveHarnessView(fullDeps()));
    expect(first).toBe(second);
  });
});

describe("harness view: сериализация (H18.2)", () => {
  it("побайтово стабильна и не зависит от CRLF", () => {
    const lf = harnessViewFromSnapshot({ system: "a\nb", tools: [] });
    const crlf = harnessViewFromSnapshot({ system: "a\r\nb", tools: [] });
    expect(serializeHarnessView(lf)).toBe(serializeHarnessView(crlf));
    expect(serializeHarnessView(lf).endsWith("\n")).toBe(true);
  });

  it("ключи верхнего уровня отсортированы", () => {
    const text = serializeHarnessView(
      harnessViewFromSnapshot({ system: "x", tools: [] }),
    );
    const firstKey = text.split("\n")[1].trim().split(":")[0];
    expect(firstKey).toBe('"blocks"');
  });
});
