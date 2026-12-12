import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildEvidencePack } from "../src/modules/critic/evidence";
import { renderPack } from "../src/modules/critic/client-render";
import { CRITIC_SYSTEM_PROMPT } from "../src/modules/critic/client";
import { buildMemoryExcerpt } from "../src/modules/memory/excerpt";
import { MemoryStore } from "../src/modules/memory/store";

/**
 * Сессия ses_mxkrw2u7: агент ответил из [Memory facts] (0 tool-вызовов),
 * критик вернул concern («нет web grounding»), ответ отозвали, а директива
 * погнала агента в 7 пустых web-вызовов. Критик слеп к памяти: пакет
 * доказательств не содержит среза заметок, а системный промпт критика не
 * знает, что restate датированной заметки — это grounding.
 */
describe("critic memory evidence (ses_mxkrw2u7)", () => {
  let tmpDir = "";
  afterEach(() => {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = "";
  });

  function memoryWithFacts(): MemoryStore {
    tmpDir = mkdtempSync(join(tmpdir(), "mma-critic-mem-"));
    const store = new MemoryStore(tmpDir, { enabled: false });
    writeFileSync(
      join(tmpDir, "facts.md"),
      "# Facts\n\n- **2026-12-08 18:54:37** — Цены на оперативку: KF436C18BB/16 — от 837,21 BYN\n",
      "utf-8",
    );
    return store;
  }

  it("builds a bounded excerpt from the memory store tail", () => {
    const excerpt = buildMemoryExcerpt(memoryWithFacts());
    expect(excerpt).toContain("837,21");
    expect(excerpt).toContain("2026-12-08");
  });

  it("returns undefined when the store has no entries", () => {
    tmpDir = mkdtempSync(join(tmpdir(), "mma-critic-mem-"));
    expect(buildMemoryExcerpt(new MemoryStore(tmpDir, { enabled: false }))).toBeUndefined();
  });

  it("carries the memory excerpt into the evidence pack", () => {
    const pack = buildEvidencePack({
      task: "напомни детали обновления оперативки",
      toolEvents: [],
      answerText: "KF436C18BB/16 — от 837,21 BYN (из заметки от 2026-12-08)",
      memoryExcerpt: "[Memory facts]:\n- **2026-12-08 18:54:37** — KF436C18BB/16 — от 837,21 BYN",
    });
    expect(pack.memoryExcerpt).toContain("837,21");
  });

  it("renders the MEMORY section so the critic sees the notes", () => {
    const pack = buildEvidencePack({
      task: "напомни детали обновления оперативки",
      toolEvents: [],
      answerText: "KF436C18BB/16 — от 837,21 BYN (из заметки от 2026-12-08)",
      memoryExcerpt: "[Memory facts]:\n- **2026-12-08 18:54:37** — KF436C18BB/16 — от 837,21 BYN",
    });
    const text = renderPack(pack);
    expect(text).toContain("MEMORY");
    expect(text).toContain("837,21");
  });

  it("critic prompt treats verbatim memory restatements as grounded", () => {
    expect(CRITIC_SYSTEM_PROMPT).toContain("MEMORY");
  });
});
