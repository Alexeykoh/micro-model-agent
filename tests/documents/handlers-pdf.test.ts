import { describe, expect, it } from "vitest";
import { DEFAULT_DOC_LIMITS } from "../../src/modules/documents/bound";
import { MAX_PAGES, pdfHandler } from "../../src/modules/documents/handlers/pdf";
import { buildRegistry } from "../../src/modules/documents/registry";
import type { DocumentIR } from "../../src/modules/documents/ir";
import type { PageRange } from "../../src/modules/documents/handler";
import type { Logger } from "../../src/logger/app-logger";
import { renderDocumentRead } from "../../src/modules/documents/read";
import { buildPdf, helloPdf, malformedPdf, multiPagePdf, noTextPdf, outlinePdf } from "./fixtures-pdf";

const logger = { debug() {}, info() {}, warn() {}, error() {} } as unknown as Logger;
const ctx = (limits = DEFAULT_DOC_LIMITS, pageRange?: PageRange) => ({
  logger,
  limits,
  ...(pageRange ? { pageRange } : {}),
});
const src = (bytes: Uint8Array, display = "doc.pdf") => ({
  path: display,
  display,
  ext: ".pdf",
  bytes: async () => bytes,
});

/** Весь текст блоков IR (heading/paragraph) — склейка через перевод строки. */
function allText(ir: DocumentIR): string {
  return ir.blocks
    .map((b) => (b.kind === "heading" || b.kind === "paragraph" ? b.text : ""))
    .join("\n");
}

describe("pdfHandler", () => {
  it("текстовый PDF → format/pages, текст «Hello», непустой outline", async () => {
    const bytes = helloPdf();
    const ir = await pdfHandler.parse(ctx(), src(bytes));
    expect(ir.meta.format).toBe("pdf");
    expect(ir.meta.title).toBe("doc.pdf");
    expect(ir.meta.pages).toBe(1);
    expect(ir.meta.bytes).toBe(bytes.length);
    expect(ir.meta.degraded).toBeUndefined();
    expect(allText(ir)).toContain("Hello");
    expect(ir.outline.length).toBeGreaterThan(0);
    expect(ir.outline[0].kind).toBe("section");
    expect(ir.outline[0].level).toBe(1);
  });

  it("PDF без текстового слоя → degraded с причиной, без исключения (INV-D5)", async () => {
    const ir = await pdfHandler.parse(ctx(), src(noTextPdf()));
    expect(ir.meta.pages).toBe(1);
    expect(ir.meta.degraded?.reason).toBeTruthy();
    expect(ir.blocks).toEqual([]);
  });

  it("почти скан: текст лишь на малой доле страниц → degraded", async () => {
    const page = Array.from({ length: 5 }, () => "Normal text line").join("\n");
    const pages = [{ text: page }, ...Array.from({ length: 9 }, () => ({}))];
    const ir = await pdfHandler.parse(ctx(), src(buildPdf(pages)));
    expect(ir.meta.degraded?.reason).toMatch(/скан/);
    expect(ir.meta.degraded?.reason).toContain("1 из 10");
  });

  it("тонкий текстовый слой: мало символов на страницу → degraded", async () => {
    const pages = Array.from({ length: 16 }, (_, i) => ({ text: `P${i}` }));
    const ir = await pdfHandler.parse(ctx(), src(buildPdf(pages)));
    expect(ir.meta.degraded?.reason).toMatch(/скан/);
  });

  it("нормальный текстовый PDF не помечается degraded", async () => {
    const page = Array.from({ length: 5 }, () => "Normal text line").join("\n");
    const pages = Array.from({ length: 5 }, () => ({ text: page }));
    const ir = await pdfHandler.parse(ctx(), src(buildPdf(pages)));
    expect(ir.meta.degraded).toBeUndefined();
  });

  it("многостраничный PDF → meta.pages и текст каждой страницы", async () => {
    const ir = await pdfHandler.parse(ctx(), src(multiPagePdf(["One", "Two", "Three"])));
    expect(ir.meta.pages).toBe(3);
    const text = allText(ir);
    expect(text).toContain("One");
    expect(text).toContain("Two");
    expect(text).toContain("Three");
    expect(ir.outline).toHaveLength(3);
  });

  it("закладки: outline из getOutline() с уровнями (pushOutline)", async () => {
    const ir = await pdfHandler.parse(ctx(), src(outlinePdf()));
    expect(ir.outline.map((n) => [n.title, n.level])).toEqual([
      ["Chapter One", 1],
      ["Chapter Two", 1],
      ["Sub", 2],
    ]);
    expect(ir.outline.every((n) => n.kind === "section")).toBe(true);
  });

  it("закладки: каждый раздел читается через section:<title> (bookmarked PDF)", async () => {
    const bytes = buildPdf(
      [{ text: "First body" }, { text: "Second body" }],
      [
        { title: "Chapter One", page: 1 },
        { title: "Chapter Two", page: 2 },
      ],
    );
    const ir = await pdfHandler.parse(ctx(), src(bytes));

    const headings = ir.blocks
      .filter((b) => b.kind === "heading")
      .map((b) => (b.kind === "heading" ? b.text : ""));
    expect(headings).toEqual(["Chapter One", "Chapter Two"]);
    // Адресация страниц: закладки и блоки несут номер страницы (1-based).
    expect(ir.outline.map((n) => n.page)).toEqual([1, 2]);
    expect(ir.blocks.map((b) => b.page)).toEqual([1, 1, 2, 2]);

    const first = renderDocumentRead(ir, { kind: "section", arg: "Chapter One" });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.text).toContain("First body");
      expect(first.text).not.toContain("Second body");
    }

    const second = renderDocumentRead(ir, { kind: "section", arg: "Chapter Two" });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.text).toContain("Second body");
      expect(second.text).not.toContain("First body");
    }
  });

  it("закладки за пределом MAX_PAGES не попадают в карту (иначе раздел не читается)", async () => {
    const total = MAX_PAGES + 5;
    const texts = Array.from({ length: total }, (_, i) => `Page ${i + 1}`);
    const bytes = buildPdf(texts, [
      { title: "First", page: 1 },
      { title: "Last", page: total },
    ]);
    const ir = await pdfHandler.parse(ctx(), src(bytes));
    expect(ir.outline.map((n) => n.title)).toEqual(["First"]);
    expect(renderDocumentRead(ir, { kind: "section", arg: "First" }).ok).toBe(true);
  });

  it("страниц > MAX_PAGES → meta.pages истинный, разобраны первые MAX_PAGES (INV-D5)", async () => {
    const total = MAX_PAGES + 5;
    const texts = Array.from({ length: total }, (_, i) => `Page ${i + 1}`);
    const ir = await pdfHandler.parse(ctx(), src(multiPagePdf(texts)));
    expect(ir.meta.pages).toBe(total);
    expect(ir.blocks).toHaveLength(MAX_PAGES);
    expect(ir.outline).toHaveLength(MAX_PAGES);
    expect(ir.meta.degraded?.reason).toBeTruthy();
  });

  it("pageRange читает окно страниц и честно сообщает диапазон", async () => {
    const line = Array.from({ length: 5 }, () => "Normal text line").join("\n");
    const pages = Array.from({ length: 10 }, (_, i) => ({ text: `Page ${i + 1}\n${line}` }));
    const bytes = buildPdf(pages);

    const ir = await pdfHandler.parse(ctx(DEFAULT_DOC_LIMITS, { from: 6, to: 8 }), src(bytes));
    expect(ir.meta.pages).toBe(10);
    expect(ir.blocks.map((b) => b.page)).toEqual([6, 6, 7, 7, 8, 8]);
    expect(ir.meta.degraded?.reason).toContain("6–8");
    expect(ir.meta.degraded?.reason).toContain("из 10");

    const outside = await pdfHandler.parse(
      ctx(DEFAULT_DOC_LIMITS, { from: 99, to: 100 }),
      src(bytes),
    );
    expect(outside.blocks).toEqual([]);
    expect(outside.meta.degraded?.reason).toContain("вне документа");
  });

  it("битый PDF → parse бросает (fail-open — задача тула, INV-D5)", async () => {
    await expect(pdfHandler.parse(ctx(), src(malformedPdf()))).rejects.toThrow();
  });

  it("detect проходит по %PDF- magic и не проходит по ZIP", () => {
    const pdf = new TextEncoder().encode("%PDF-1.4");
    expect(pdfHandler.detect?.(pdf)).toBe(true);
    expect(pdfHandler.detect?.(new Uint8Array([0x50, 0x4b, 0x03, 0x04]))).toBe(false);
  });

  it(".pdf резолвится в pdf при включённой группе pdf (реестр)", () => {
    const reg = buildRegistry({ enabled: true, groups: ["pdf"], handlers: [pdfHandler] });
    const magic = new TextEncoder().encode("%PDF-");
    expect(reg.resolve("a.pdf", magic)?.id).toBe("pdf");
    expect(reg.active().groups).toContain("pdf");
  });
});
