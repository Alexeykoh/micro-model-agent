/**
 * Аудит LLM-стрима (HPLL1O), п.3: матч модели `/models` — exact или
 * boundary-delimited, без подстрок; пустой id = unknown.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  findModelEntry,
  matchesModel,
  modelNameMatches,
} from "../../src/llm/openai-compat-models";
import { probeModel } from "../../src/llm/model-loader";

describe("modelNameMatches", () => {
  it("точное совпадение", () => {
    expect(modelNameMatches("gpt-4", "gpt-4")).toBe(true);
  });

  it("подстрока не совпадает: gpt-4 ≠ gpt-4o", () => {
    expect(modelNameMatches("gpt-4o", "gpt-4")).toBe(false);
    expect(modelNameMatches("gpt-4", "gpt-4o")).toBe(false);
  });

  it("разделённый vendor-префикс/тег совпадает в обе стороны", () => {
    expect(modelNameMatches("qwen/qwen3.5-9b", "qwen3.5-9b")).toBe(true);
    expect(modelNameMatches("qwen3.5-9b", "qwen/qwen3.5-9b")).toBe(true);
    expect(modelNameMatches("qwen3:8b", "qwen3")).toBe(true);
  });

  it("пустой id — unknown, не совпадение с первой записью", () => {
    expect(modelNameMatches("gpt-4", "")).toBe(false);
    expect(modelNameMatches("", "gpt-4")).toBe(false);
  });
});

describe("matchesModel / findModelEntry", () => {
  it("не матчит чужую модель по подстроке", () => {
    expect(matchesModel({ id: "gpt-4o" }, "gpt-4")).toBe(false);
    expect(matchesModel({ id: "gpt-4" }, "gpt-4")).toBe(true);
  });

  it("пустой запрос не выбирает первую запись списка", () => {
    expect(findModelEntry([{ id: "first" }, { id: "second" }], "")).toBeUndefined();
  });

  it("exact выигрывает у boundary-совпадения", () => {
    const list = [{ id: "vendor/gpt-4" }, { id: "gpt-4" }];
    expect(findModelEntry(list, "gpt-4")?.id).toBe("gpt-4");
  });

  it("неоднозначный префикс = unknown", () => {
    const list = [{ id: "vendor/gpt-4" }, { id: "other/gpt-4" }];
    expect(findModelEntry(list, "gpt-4")).toBeUndefined();
  });

  it("единственный boundary-кандидат находится", () => {
    expect(findModelEntry([{ id: "qwen/qwen3.5-9b" }], "qwen3.5-9b")?.id).toBe(
      "qwen/qwen3.5-9b",
    );
  });
});

describe("probeModel: без ложного матча по подстроке", () => {
  let originalFetch: typeof global.fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("gpt-4 не получает метаданные gpt-4o", async () => {
    global.fetch = (async () => ({
      ok: true,
      json: async () => ({ models: [{ key: "gpt-4o", max_context_length: 128000 }] }),
    })) as unknown as typeof fetch;
    expect(await probeModel("http://localhost:1234/v1", "gpt-4")).toBeNull();
  });

  it("пустой id модели не матчит первую запись", async () => {
    global.fetch = (async () => ({
      ok: true,
      json: async () => ({ models: [{ key: "first", max_context_length: 999 }] }),
    })) as unknown as typeof fetch;
    expect(await probeModel("http://localhost:1234/v1", "")).toBeNull();
  });
});
