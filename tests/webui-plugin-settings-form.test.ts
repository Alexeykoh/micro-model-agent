// Plugin settings subpage: grouped sections come from the plugin's own schema.
import { describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom();
const { pluginSettingsForm } = await import(
  "../src/modules/webui/assets/js/settings/plugin-settings-form.js"
);

type Dict = Record<string, unknown>;

function render(schema: Dict[]): HTMLElement {
  const form = pluginSettingsForm("demo", { schema, values: {} });
  document.body.appendChild(form);
  return form;
}

function names(form: HTMLElement): string[] {
  return Array.from(form.querySelectorAll(".row .row-name")).map((n) => n.textContent ?? "");
}

function headings(form: HTMLElement): string[] {
  return Array.from(form.querySelectorAll(".pform-group")).map((n) => n.textContent ?? "");
}

describe("pluginSettingsForm: grouped sections", () => {
  it("renders legacy defs without any group heading", () => {
    const form = render([
      { key: "greeting", type: "string", title: "Greeting" },
      { key: "retries", type: "number", title: "Retries" },
    ]);
    expect(headings(form)).toEqual([]);
    expect(names(form)).toEqual(["Greeting", "Retries"]);
  });

  it("groups defs by group in first-appearance order with headings", () => {
    const form = render([
      { key: "clientId", type: "string", title: "Client ID", group: "Google" },
      { key: "appId", type: "string", title: "App ID", group: "Apple" },
      { key: "secret", type: "string", title: "Secret", group: "Google" },
    ]);
    expect(headings(form)).toEqual(["Google", "Apple"]);
    expect(names(form)).toEqual(["Client ID", "Secret", "App ID"]);
  });

  it("puts ungrouped keys into an implicit headingless first section", () => {
    const form = render([
      { key: "a", type: "string", title: "A" },
      { key: "b", type: "string", title: "B", group: "Права" },
      { key: "c", type: "string", title: "C" },
    ]);
    expect(headings(form)).toEqual(["Права"]);
    expect(names(form)).toEqual(["A", "C", "B"]);
    const kids = Array.from(form.children);
    expect(kids[0]?.classList.contains("row")).toBe(true);
    expect(kids[2]?.classList.contains("pform-group")).toBe(true);
  });
});
