/**
 * Аудит ядра 2026-12-11 (Medium): `summarizeOldTurns` сообщает причину
 * fail-open (провайдер/пустой ответ), иначе деградация до ledger-only
 * неотличима от штатной работы.
 */
import { describe, it, expect } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { summarizeOldTurns } from "../../src/core/context/compaction-llm-summary";
import type { LLMProvider } from "../../src/llm/provider";

function failingProvider(): LLMProvider {
  return {
    model: "fake",
    contextWindow: 32768,
    async *chat() {
      throw new Error("boom provider");
    },
    countTokens: (t: string) => Math.ceil(t.length / 4),
    listModels: async () => ["fake"],
  };
}

function emptyProvider(): LLMProvider {
  return {
    model: "fake",
    contextWindow: 32768,
    async *chat() {
      /* no chunks */
    },
    countTokens: (t: string) => Math.ceil(t.length / 4),
    listModels: async () => ["fake"],
  };
}

describe("summarizeOldTurns diagnostics", () => {
  it("reports a provider failure", async () => {
    const causes: string[] = [];
    const out = await summarizeOldTurns({
      provider: failingProvider(),
      text: "user: hello",
      cacheDir: mkdtempSync(join(tmpdir(), "cmp-diag-")),
      onDiagnostic: (cause) => causes.push(cause),
    });

    expect(out).toBeNull();
    expect(causes.join("\n")).toContain("boom provider");
  });

  it("reports an empty response", async () => {
    const causes: string[] = [];
    const out = await summarizeOldTurns({
      provider: emptyProvider(),
      text: "user: hello",
      cacheDir: mkdtempSync(join(tmpdir(), "cmp-diag-")),
      onDiagnostic: (cause) => causes.push(cause),
    });

    expect(out).toBeNull();
    expect(causes.join("\n")).toContain("empty response");
  });
});
