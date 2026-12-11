/**
 * Аудит ядра 2026-12-11 (Low): подсказки переполнения контекста локализованы.
 * До фикса `run "mma context …"` / `edit "…"` / `increase contextWindow …`
 * были захардкожены по-английски.
 */
import { describe, it, expect, afterEach } from "bun:test";
import { contextWindowHint, overflowHint } from "../../src/core/prompt-overflow";
import { setLocale } from "../../src/i18n/index";

afterEach(() => setLocale("en"));

describe("prompt overflow hints i18n", () => {
  it("localizes the global command hint", () => {
    setLocale("ru");
    const hint = contextWindowHint({ contextWindow: 32000, provider: {} } as never, "/cfg", 65536);
    expect(hint).toContain("выполни");
    expect(hint).toContain("mma context 65536");
  });

  it("localizes the provider entry hint", () => {
    setLocale("ru");
    const config = {
      contextWindow: 32000,
      provider: {
        active: "lmstudio",
        entries: [{ label: "lmstudio", contextWindow: 65536 }],
      },
    } as never;
    const hint = contextWindowHint(config, "/cfg", 65536);
    expect(hint).toContain("отредактируй");
    expect(hint).toContain("provider.json");
  });

  it("localizes the fallback increase-window hint", () => {
    setLocale("ru");
    const config = {
      contextWindow: 32000,
      contextBudget: { systemPrompt: 0.1 },
      provider: {},
    } as never;
    const hint = overflowHint(config, undefined, 9079);
    expect(hint).toContain("увеличь contextWindow");
  });
});
