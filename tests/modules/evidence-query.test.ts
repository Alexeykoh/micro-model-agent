import { describe, it, expect } from "vitest";
import { createEvidencePort } from "../../src/modules/evidence/api";
import { buildEvidenceIndex } from "../../src/modules/evidence/index";
import { queryEvidence } from "../../src/modules/evidence/query";

const PAGE = [
  "# Цены",
  "Велосипед Rockhopper: 749,99 BYN",
  "Велосипед Marlin: 1 250 BYN",
  "Разовое посещение: 29 BYN",
  "Скидка: 15%",
  "Курс: 0,036509 BYN",
].join("\n");

describe("queryEvidence", () => {
  const index = buildEvidenceIndex("https://shop.example", PAGE, "query-hash");

  it("returns prices with anchors for a price question", () => {
    const hits = queryEvidence(index, "цены");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((f) => f.kind === "price")).toBe(true);
    expect(hits.every((f) => /^#e:\d+$/.test(f.anchor))).toBe(true);
  });

  it("respects topK and caps the output", () => {
    expect(queryEvidence(index, "цены", 1)).toHaveLength(1);
    expect(queryEvidence(index, "цены", 100).length).toBeLessThanOrEqual(20);
  });

  it("boosts a currency mentioned in the question", () => {
    const hits = queryEvidence(index, "цены в рублях");
    expect(hits.length).toBeGreaterThan(0);
  });

  it("returns an empty list for an empty question", () => {
    expect(queryEvidence(index, "")).toEqual([]);
  });
});

describe("EvidencePort", () => {
  it("ingests, resolves and queries through one port", () => {
    const port = createEvidencePort();
    const index = port.ingest("https://shop.example", PAGE, "port-hash", "s1");
    expect(port.resolve(index.handle, "s1")?.totalFacts).toBe(index.totalFacts);
    expect(port.resolve(index.handle, "s2")).toBeNull();
    const hits = port.query(index.handle, "s1", "цены", 2);
    expect(hits).toHaveLength(2);
    expect(hits[0].anchor).toMatch(/^#e:\d+$/);
    expect(port.query("ev:web:missing", "s1", "цены")).toEqual([]);
  });
});

const SELLER_PAGE = [
  "# Prices",
  "ООО Медиа Маркет групп",
  "984,60 ƃ",
  "ООО Цифровая сеть",
  "1 029,00 BYN",
  "3,9 34 отзыва",
  "–7%",
].join("\n");

describe("queryEvidence: продавцы и цены", () => {
  it("returns price facts with context for a sellers-and-prices question", () => {
    const sellerIndex = buildEvidenceIndex("https://shop.example", SELLER_PAGE, "seller-query-hash");
    const hits = queryEvidence(sellerIndex, "продавцы и цены");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((f) => f.kind === "price")).toBe(true);
    expect(hits.every((f) => typeof f.context === "string" && f.context.length > 0)).toBe(true);
    expect(hits.some((f) => f.context.includes("ООО Медиа Маркет групп"))).toBe(true);
  });

  it("defaults to topK 10", () => {
    const many = Array.from({ length: 15 }, (_, i) => `Магазин ${i}: ${100 + i},00 BYN`).join("\n");
    const manyIndex = buildEvidenceIndex("https://shop.example", many, "many-hash");
    expect(queryEvidence(manyIndex, "цены")).toHaveLength(10);
  });
});
