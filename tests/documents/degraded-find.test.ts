/** Деградация PDF переживает кэш и видна в document_index/document_find (INV-D5). */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { t } from "../../src/i18n/index";
import { pdfHandler } from "../../src/modules/documents/handlers/pdf";
import { buildRegistry } from "../../src/modules/documents/registry";
import { documentFindTool } from "../../src/modules/documents/tools/document-find";
import { documentIndexTool } from "../../src/modules/documents/tools/document-index";
import type { ToolContext } from "../../src/tools/types";
import { buildPdf } from "./fixtures-pdf";

const dir = mkdtempSync(join(tmpdir(), "doc-degraded-"));
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const ctx = { baseDir: dir, logger } as unknown as ToolContext;
const registry = buildRegistry({ enabled: true, groups: ["pdf"], handlers: [pdfHandler] });

/** «Почти скан»: десять страниц, текст только на одной. */
const page = Array.from({ length: 5 }, () => "Only caption").join("\n");
writeFileSync(
  join(dir, "scan.pdf"),
  buildPdf([{ text: page }, ...Array.from({ length: 9 }, () => ({}))]),
);

describe("degraded PDF in index/search", () => {
  it("document_index называет документы без текстового слоя", async () => {
    const res = await documentIndexTool(registry).handler(ctx, { dir: "." });
    expect(res.success).toBe(true);
    expect(String(res.output)).toContain(t("documents.index_degraded", { files: "scan.pdf" }));
  });

  it("document_find предупреждает о деградировавших документах и после чтения кэша", async () => {
    const res = await documentFindTool(registry).handler(ctx, { dir: ".", query: "caption" });
    expect(res.success).toBe(true);
    expect(String(res.output)).toContain(t("documents.find_degraded", { files: "scan.pdf" }));
  });
});
