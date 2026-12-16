// Real DOM coverage for the structured customRules editor (rules cards).
import { describe, it, expect } from "vitest";
import { Window } from "happy-dom";

const win = new Window({ url: "http://localhost/" });
const g = globalThis as Record<string, unknown>;
g.window = win;
g.document = win.document;
g.location = win.location;
g.localStorage = win.localStorage;

const { controlFor } = await import("../src/modules/webui/assets/js/settings/controls.js");
const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.settings.custom_rules.bad_regex": "invalid regex pattern or flags",
    "web.settings.custom_rules.pattern_required": "fill the regex pattern",
    "web.settings.custom_rules.name_required": "fill the rule name",
  },
};

type Dict = Record<string, unknown>;

function ctx(over: Dict = {}): Dict {
  return {
    label: "custom rules",
    enumLabel: (v: string) => v,
    emptyLabel: "-",
    fieldLabel: (k: string) => k,
    post: () => {},
    ...over,
  };
}

const rulesDef = {
  key: "security.dataPolicy.customRules",
  valueType: "json",
  editor: { kind: "rules" },
};

const sample = [
  { name: "emp", pattern: "EMP-\\d{6}", dataClass: "pii", confidence: 0.95, flags: "i" },
];

describe("settings controlFor: structured custom rules editor", () => {
  it("renders one card per rule with wide pattern field and meta controls", () => {
    const node = controlFor(rulesDef, sample, ctx());
    expect(node.classList.contains("rulesctl")).toBe(true);
    const cards = node.querySelectorAll(".rule-card");
    expect(cards.length).toBe(1);
    const pattern = node.querySelector(".rule-pattern textarea") as HTMLTextAreaElement;
    expect(pattern.value).toBe("EMP-\\d{6}");
    expect(String(pattern.rows)).toBe("2");
    expect((node.querySelector(".rule-meta select") as HTMLSelectElement).value).toBe("pii");
    expect((node.querySelector(".rule-meta input[type=number]") as HTMLInputElement).value).toBe("0.95");
    const flags = [...node.querySelectorAll(".rule-flag input")] as HTMLInputElement[];
    expect(flags.map((f) => f.checked)).toEqual([true, false, false, false]);
  });

  it("posts a structured rule when fields change", () => {
    let posted: unknown;
    const node = controlFor(rulesDef, [], ctx({ post: (v: unknown) => (posted = v) }));
    const add = node.querySelector(".rules-add") as HTMLButtonElement;
    add.click();
    const card = node.querySelector(".rule-card")!;
    const name = card.querySelector(".rule-name input") as HTMLInputElement;
    name.value = "ticket";
    name.dispatchEvent(new win.Event("input"));
    name.dispatchEvent(new win.Event("change"));
    expect(posted).toBeUndefined(); // pattern is still empty -> invalid draft, no POST
    expect((node.querySelector(".json-err") as HTMLElement).hidden).toBe(false);

    const pattern = card.querySelector(".rule-pattern textarea") as HTMLTextAreaElement;
    pattern.value = "TCK-[A-Z]{2}\\d{3}";
    pattern.dispatchEvent(new win.Event("input"));
    pattern.dispatchEvent(new win.Event("change"));
    const select = card.querySelector(".rule-meta select") as HTMLSelectElement;
    select.value = "secret";
    select.dispatchEvent(new win.Event("change"));
    const conf = card.querySelector(".rule-meta input[type=number]") as HTMLInputElement;
    conf.value = "0.9";
    conf.dispatchEvent(new win.Event("input"));
    conf.dispatchEvent(new win.Event("change"));
    const flagI = card.querySelectorAll(".rule-flag input")[0] as HTMLInputElement;
    flagI.checked = true;
    flagI.dispatchEvent(new win.Event("change"));

    expect(JSON.parse(String(posted))).toEqual([
      {
        name: "ticket",
        pattern: "TCK-[A-Z]{2}\\d{3}",
        dataClass: "secret",
        flags: "i",
        confidence: 0.9,
      },
    ]);
    expect((node.querySelector(".json-err") as HTMLElement).hidden).toBe(true);
  });

  it("rejects an invalid regex without posting", () => {
    let posted = "unset";
    const node = controlFor(rulesDef, sample, ctx({ post: (v: unknown) => (posted = v) }));
    const pattern = node.querySelector(".rule-pattern textarea") as HTMLTextAreaElement;
    pattern.value = "(";
    pattern.dispatchEvent(new win.Event("input"));
    pattern.dispatchEvent(new win.Event("change"));
    expect(posted).toBe("unset");
    const err = node.querySelector(".json-err") as HTMLElement;
    expect(err.hidden).toBe(false);
    expect(err.textContent).toContain("invalid regex");
  });

  it("removes a rule and posts the remaining array", () => {
    let posted: unknown;
    const node = controlFor(rulesDef, [...sample, { name: "second", pattern: "X\\d+" }], ctx({ post: (v: unknown) => (posted = v) }));
    const rm = node.querySelector(".rule-card .table-rm") as HTMLButtonElement;
    rm.click();
    expect(JSON.parse(String(posted))).toEqual([
      { name: "second", pattern: "X\\d+", dataClass: "pii" },
    ]);
  });

  it("shows an empty state and allows adding the first rule", () => {
    const node = controlFor(rulesDef, [], ctx());
    expect(node.querySelector(".rules-empty")).toBeTruthy();
    (node.querySelector(".rules-add") as HTMLButtonElement).click();
    expect(node.querySelectorAll(".rule-card").length).toBe(1);
    expect(node.querySelector(".rules-empty")).toBeNull();
  });
});
