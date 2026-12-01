import { describe, expect, it } from "vitest";
import { queryStems, stem, textStems, tokenize } from "../../src/modules/documents/tokenize";

describe("tokenize/stem", () => {
  it("токенизирует, приводит регистр и убирает стоп-слова", () => {
    expect(tokenize("Договоры и поставки, PDF!")).toEqual(["договоры", "поставки", "pdf"]);
  });

  it("сводит русские словоформы к одной основе", () => {
    expect(stem("договоры")).toBe(stem("договор"));
    expect(stem("цены")).toBe(stem("цена"));
    expect(stem("ценой")).toBe(stem("цена"));
    expect(stem("поставки")).toBe(stem("поставка"));
  });

  it("сводит частые английские формы", () => {
    expect(stem("containers")).toBe("container");
    expect(stem("deploying")).toBe("deploy");
  });

  it("queryStems уникальны, textStems сохраняет повторы для TF", () => {
    expect(queryStems("договоры договор и договора")).toEqual(["договор"]);
    expect(textStems("beta beta")).toEqual(["beta", "beta"]);
  });
});
