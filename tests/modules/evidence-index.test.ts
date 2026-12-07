import { describe, it, expect } from "vitest";
import { buildEvidenceIndex } from "../../src/modules/evidence/index";

const PAGE = [
  "Каталог велосипедов",
  "# Велосипеды",
  "Rockhopper: 749",
  ",99 ƃ",
  "Цена: 1 250 BYN",
  "Курс: 0,036509 BYN",
  "Дата: 6.12.2026",
].join("\n");

describe("buildEvidenceIndex", () => {
  it("builds sections and facts from multiline text", () => {
    const index = buildEvidenceIndex("https://shop.example", PAGE, "deadbeefcafe");
    expect(index.url).toBe("https://shop.example");
    expect(index.hash).toBe("deadbeefcafe");
    expect(index.handle).toMatch(/^ev:web:/);
    expect(index.totalLines).toBe(7);
    expect(index.sections.map((s) => s.anchor)).toEqual(["#s:1", "#s:2"]);
    expect(index.sections[1].title).toBe("Велосипеды");
    expect(index.totalFacts).toBe(2);
    expect(index.facts.map((f) => f.anchor)).toEqual(["#e:1", "#e:2"]);
  });

  it("normalizes a price broken across lines and keeps raw", () => {
    const index = buildEvidenceIndex("https://shop.example", PAGE, "deadbeefcafe");
    const first = index.facts[0];
    expect(first.value).toBe("749.99");
    expect(first.currency).toBe("BYN");
    expect(first.kind).toBe("price");
    expect(first.raw).toContain("749\n,99 ƃ");
    expect(first.line).toBe(3);
  });

  it("does not index dates or currency rates as prices", () => {
    const index = buildEvidenceIndex("https://shop.example", PAGE, "deadbeefcafe");
    const values = index.facts.map((f) => f.value);
    expect(values).toContain("1250");
    expect(values).not.toContain("0.036509");
    expect(values).not.toContain("6.12.2026");
    expect(values).not.toContain("2026");
  });

  it("keeps anchors stable for the same hash", () => {
    const a = buildEvidenceIndex("https://shop.example", PAGE, "deadbeefcafe");
    const b = buildEvidenceIndex("https://shop.example", PAGE, "deadbeefcafe");
    expect(a.facts.map((f) => f.anchor)).toEqual(b.facts.map((f) => f.anchor));
    expect(a.sections.map((s) => s.anchor)).toEqual(b.sections.map((s) => s.anchor));
    expect(a.facts.map((f) => f.value)).toEqual(b.facts.map((f) => f.value));
  });

  it("caps the number of facts", () => {
    const text = Array.from({ length: 600 }, (_, i) => `Цена ${i + 1}: ${i + 1} BYN`).join("\n");
    const index = buildEvidenceIndex("https://shop.example", text, "cap");
    expect(index.facts.length).toBeLessThanOrEqual(500);
    expect(index.totalFacts).toBe(index.facts.length);
  });
});

/** Живой прогон 2026-12-07: цена без имени продавца заставляла агента идти в browser. */
const SELLER_PAGE = [
  "Apple AirPods Pro 3",
  "3,9 34 отзыва",
  "–7%",
  "ООО Медиа Маркет групп",
  "984,60 ƃ",
  "Цена: 1 029,00 BYN",
].join("\n");

describe("buildEvidenceIndex: контекст и мусор", () => {
  it("keeps the seller name in the context window next to a price", () => {
    const index = buildEvidenceIndex("https://shop.example", SELLER_PAGE, "seller-hash");
    const price = index.facts.find((f) => f.value === "984.60");
    expect(price).toBeDefined();
    expect(price?.kind).toBe("price");
    expect(price?.context).toContain("ООО Медиа Маркет групп");
    // raw остаётся дословным: окно контекста его не переписывает.
    expect(price?.raw).toBe("984,60 ƃ");
  });

  it("does not classify ratings, percents or review counts as prices", () => {
    const index = buildEvidenceIndex("https://shop.example", SELLER_PAGE, "seller-hash");
    const prices = index.facts.filter((f) => f.kind === "price").map((f) => f.value);
    expect(prices).not.toContain("3.9");
    expect(prices).not.toContain("34");
    expect(prices).not.toContain("7");
    expect(index.facts.some((f) => f.value === "3.9" && f.kind === "rating")).toBe(true);
    expect(index.facts.some((f) => f.value === "7" && f.kind === "percent")).toBe(true);
  });

  it("marks accessory and other-product prices as other, not price", () => {
    const page = [
      "# Apple AirPods Pro 3",
      "ООО Медиа Маркет групп 984,60 ƃ",
      "# Аксессуары",
      "Hoco чехол 79,00 ƃ",
      "# Другие товары",
      "Смарт-часы 1 529,00 ƃ",
    ].join("\n");
    const index = buildEvidenceIndex("https://shop.example", page, "accessory-hash");
    expect(index.facts.find((f) => f.value === "984.60")?.kind).toBe("price");
    expect(index.facts.find((f) => f.value === "79.00")?.kind).toBe("other");
    expect(index.facts.find((f) => f.value === "1529.00")?.kind).toBe("other");
  });
});
