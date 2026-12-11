import { describe, expect, it } from "vitest";
import { probeModel, probeProviderContext } from "../../src/llm/provider-context";
import { probeLlamaCpp } from "../../src/llm/native-context";

/** Заведомо невалидный URL: fetch бросает и не зависит от сети/прокси. */
const DEAD = "http://";

interface LogEntry {
  msg: string;
  meta?: Record<string, unknown>;
}

function captureLog(): { log: (msg: string, meta?: Record<string, unknown>) => void; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  return {
    entries,
    log: (msg, meta) => entries.push({ msg, ...(meta ? { meta } : {}) }),
  };
}

/** INV-15: отказ пробы провайдера — не «эндпоинт промолчал». */
describe("provider probe diagnostics", () => {
  it("logs a failed LM Studio native probe", async () => {
    const capture = captureLog();
    const result = await probeModel(DEAD, "m", 50, capture.log);
    expect(result).toBeNull();
    expect(capture.entries.some((e) => e.meta?.operation === "provider.probe.lmstudio")).toBe(true);
  });

  it("logs a failed native HTTP probe (Ollama/llama.cpp)", async () => {
    const capture = captureLog();
    const result = await probeLlamaCpp(DEAD, 50, "m", capture.log);
    expect(result).toBeNull();
    const entry = capture.entries.find((e) => e.meta?.operation === "provider.probe.fetch");
    expect(entry).toBeDefined();
    expect(entry?.meta?.url).toContain("/props");
  });

  it("propagates the log sink through probeProviderContext", async () => {
    const capture = captureLog();
    await probeProviderContext(DEAD, "m", { timeoutMs: 50, log: capture.log });
    expect(capture.entries.length).toBeGreaterThan(0);
  });
});
