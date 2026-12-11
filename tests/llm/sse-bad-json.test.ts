import { describe, expect, it } from "vitest";
import { parseStreamLine } from "../../src/llm/openai-sse";
import { StreamState } from "../../src/llm/stream-state";

/** INV-15: неразборчивая строка стрима пропускается, но debug видит причину. */
describe("openai-sse bad JSON diagnostics", () => {
  it("reports the skipped line instead of swallowing it", () => {
    const calls: Array<{ msg: string; meta?: Record<string, unknown> }> = [];
    const debug = (msg: string, meta?: Record<string, unknown>) => calls.push({ msg, ...(meta ? { meta } : {}) });
    const st = new StreamState();
    const accs = new Map();
    const chunks = [...parseStreamLine("{not json", st, accs, "none", debug)];
    expect(chunks).toHaveLength(0);
    expect(calls[0]?.msg).toContain("bad JSON");
    expect(calls[0]?.meta?.cause).toBeTruthy();
    expect(calls[0]?.meta?.lineLength).toBe(9);
  });
});
