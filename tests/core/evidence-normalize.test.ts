import { describe, it, expect } from "vitest";
import {
  normalizeFactText,
  parseAmount,
  isDateLike,
  isRateLike,
  findDateSpans,
  findRateSpans,
  stripAmountSeparators,
  amountWindow,
} from "../../src/core/api/evidence-normalize";

describe("normalizeFactText", () => {
  it("applies NFKC, drops Cf and collapses whitespace", () => {
    expect(normalizeFactText("749\u00A0,\u202F99\u200Bƃ")).toBe("749 , 99ƃ");
    expect(normalizeFactText("  цена\t\n  749  ")).toBe("цена 749");
  });
});

describe("parseAmount", () => {
  it("normalizes a number broken across a line ending", () => {
    const parsed = parseAmount("749\n,99 ƃ");
    expect(parsed.value).toBe("749.99");
    expect(parsed.currency).toBe("BYN");
    expect(parsed.raw).toBe("749\n,99 ƃ");
  });

  it("treats NBSP and narrow NBSP as separators", () => {
    expect(parseAmount("749\u00A0,\u202F99 ƃ").value).toBe("749.99");
    expect(parseAmount("1\u00A0250 BYN").value).toBe("1250");
  });

  it("makes a dot decimal and a comma decimal agree", () => {
    expect(parseAmount("749.99").value).toBe(parseAmount("749,99").value);
    expect(parseAmount("749.99").value).toBe("749.99");
  });

  it("keeps grouped thousands grouped", () => {
    expect(parseAmount("45 000").value).toBe("45000");
    expect(parseAmount("1,234,567 BYN").value).toBe("1234567");
    expect(parseAmount("45,000").value).toBe("45000");
  });

  it("maps currency markers to canonical codes", () => {
    expect(parseAmount("749,99 бр").currency).toBe("BYN");
    expect(parseAmount("749,99 Br").currency).toBe("BYN");
    expect(parseAmount("749,99 BYN").currency).toBe("BYN");
    expect(parseAmount("749,99 ₽").currency).toBe("RUB");
    expect(parseAmount("749,99 руб").currency).toBe("RUB");
    expect(parseAmount("$749.99").currency).toBe("USD");
    expect(parseAmount("749,99 €").currency).toBe("EUR");
    expect(parseAmount("749,99").currency).toBeUndefined();
  });
});

describe("dates and rates are not prices", () => {
  it("recognizes dates", () => {
    for (const text of ["6.12.2026", "12.2026", "2026-12-06", "12/2026", "6.12.2026 г."]) {
      expect(isDateLike(text), text).toBe(true);
    }
    expect(isDateLike("749.99")).toBe(false);
    expect(findDateSpans("цена 749,99 от 6.12.2026").map((s) => s.start)).toHaveLength(1);
  });

  it("recognizes currency rates", () => {
    for (const text of ["0,036509", "1,2345", "0,036", "0,0455", "0,036509,123"]) {
      expect(isRateLike(text), text).toBe(true);
    }
    expect(isRateLike("749,99")).toBe(false);
    expect(isRateLike("45,000")).toBe(false);
    expect(findRateSpans("курс 0,036509 BYN; цена 749,99 Br").map((s) => s.start)).toHaveLength(1);
  });
});

describe("compatibility helpers", () => {
  it("strips separators for corpus comparison", () => {
    expect(stripAmountSeparators("45 000 и 749.99")).toBe("45000и74999");
  });

  it("finds an amount window without matching inside a longer number", () => {
    expect(amountWindow("серия 1104990 и цена 10 499 BYN", "10499")).toContain("10 499 BYN");
    expect(amountWindow("серия 1104990", "10499")).toBe("");
  });
});
