/** Номера страниц PDF: чанки, выдача поиска, карта и кэш (INV-D4). */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { t } from "../../src/i18n/index";
import { coreImageResize } from "../../src/core/api/index";
import { DocumentsCache } from "../../src/modules/documents/corpus";
import { pdfHandler } from "../../src/modules/documents/handlers/pdf";
import { buildRegistry } from "../../src/modules/documents/registry";
import { documentFindTool } from "../../src/modules/documents/tools/document-find";
import { documentMapTool } from "../../src/modules/documents/tools/document-map";
import { documentReadTool } from "../../src/modules/documents/tools/document-read";
import type { ToolContext } from "../../src/tools/types";
import { buildPdf } from "./fixtures-pdf";

const dir = mkdtempSync(join(tmpdir(), "doc-pages-"));
const logger = { debug() {}, info() {}, warn() {}, error() {} };
const ctx = { baseDir: dir, logger } as unknown as ToolContext;
const registry = buildRegistry({ enabled: true, groups: ["pdf"], handlers: [pdfHandler] });

writeFileSync(
  join(dir, "doc.pdf"),
  buildPdf([{ text: "Alpha needle" }, { text: "Beta needle" }], [
    { title: "First", page: 1 },
    { title: "Second", page: 2 },
  ]),
);

describe("PDF page numbers", () => {
  it("document_find печатает страницу попадания", async () => {
    const res = await documentFindTool(registry).handler(ctx, { dir: ".", query: "Beta" });
    expect(res.success).toBe(true);
    expect(String(res.output)).toContain("doc.pdf:Second (p.2)");
  });

  it("document_map показывает страницу раздела", async () => {
    const res = await documentMapTool(registry).handler(ctx, { path: "doc.pdf" });
    expect(res.success).toBe(true);
    expect(String(res.output)).toContain("First (p.1)");
    expect(String(res.output)).toContain("Second (p.2)");
  });

  it("document_read pages:<from>-<to> читает только окно", async () => {
    const res = await documentReadTool(registry, coreImageResize).handler(ctx, {
      path: "doc.pdf",
      selector: "pages:2-2",
    });
    expect(res.success).toBe(true);
    expect(String(res.output)).toContain("Beta needle");
    expect(String(res.output)).not.toContain("Alpha needle");
    expect(res.display).toBe(t("documents.read_pages", { from: "2", to: "2" }));
  });

  it("кэш корпуса сохраняет страницу чанка (round-trip)", async () => {
    await documentFindTool(registry).handler(ctx, { dir: ".", query: "Alpha" });
    const entries = new DocumentsCache(join(dir, ".mma"), { root: resolve(dir) }).load();
    expect(entries).not.toBeNull();
    const pages = entries?.flatMap((e) => e.chunks.map((c) => c.page)) ?? [];
    expect(pages).toContain(1);
    expect(pages).toContain(2);
  });
});
