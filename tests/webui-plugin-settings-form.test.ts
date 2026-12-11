// Plugin settings subpage: grouped keys render as tabs; legacy schemas stay flat.
import { describe, expect, it } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom();
const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.dicts = { en: { "web.settings.plugin_settings_general": "General" } };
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

function tabs(form: HTMLElement): HTMLElement[] {
  return Array.from(form.querySelectorAll(".pform-tabs .pform-tab"));
}

function panels(form: HTMLElement): HTMLElement[] {
  return Array.from(form.querySelectorAll(".pform-panel"));
}

function labels(form: HTMLElement): string[] {
  return tabs(form).map((n) => n.textContent ?? "");
}

function click(node: HTMLElement): void {
  node.dispatchEvent(new Event("click", { bubbles: true }));
}

describe("pluginSettingsForm: tabs", () => {
  it("renders legacy defs flat, without a tab bar or panels", () => {
    const form = render([
      { key: "greeting", type: "string", title: "Greeting" },
      { key: "retries", type: "number", title: "Retries" },
    ]);
    expect(tabs(form)).toEqual([]);
    expect(panels(form)).toEqual([]);
    expect(names(form)).toEqual(["Greeting", "Retries"]);
    expect(Array.from(form.children).every((k) => k.classList.contains("row"))).toBe(true);
  });

  it("renders one tab and panel per group in first-appearance order", () => {
    const form = render([
      { key: "clientId", type: "string", title: "Client ID", group: "Google" },
      { key: "appId", type: "string", title: "App ID", group: "Apple" },
      { key: "secret", type: "string", title: "Secret", group: "Google" },
    ]);
    expect(labels(form)).toEqual(["Google", "Apple"]);
    expect(form.querySelector(".pform-tabs")?.getAttribute("role")).toBe("tablist");
    expect(tabs(form).map((n) => n.getAttribute("role"))).toEqual(["tab", "tab"]);
    expect(tabs(form).map((n) => n.getAttribute("aria-selected"))).toEqual(["true", "false"]);
    expect(tabs(form).map((n) => n.dataset.group)).toEqual(["Google", "Apple"]);
    expect(panels(form).map((n) => n.getAttribute("role"))).toEqual(["tabpanel", "tabpanel"]);
    expect(panels(form).map((n) => n.dataset.group)).toEqual(["Google", "Apple"]);
    expect(panels(form).map((n) => n.hidden)).toEqual([false, true]);
    expect(names(form)).toEqual(["Client ID", "Secret", "App ID"]);
    expect(names(panels(form)[0] as HTMLElement)).toEqual(["Client ID", "Secret"]);
    expect(names(panels(form)[1] as HTMLElement)).toEqual(["App ID"]);
  });

  it("switches panels, active class and aria-selected on tab click", () => {
    const form = render([
      { key: "a", type: "string", title: "A", group: "One" },
      { key: "b", type: "string", title: "B", group: "Two" },
    ]);
    expect(tabs(form)[0]?.classList.contains("active")).toBe(true);
    click(tabs(form)[1] as HTMLElement);
    expect(panels(form).map((n) => n.hidden)).toEqual([true, false]);
    expect(tabs(form).map((n) => n.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(tabs(form)[0]?.classList.contains("active")).toBe(false);
    expect(tabs(form)[1]?.classList.contains("active")).toBe(true);
    click(tabs(form)[0] as HTMLElement);
    expect(panels(form).map((n) => n.hidden)).toEqual([false, true]);
    expect(tabs(form).map((n) => n.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  });

  it("gives ungrouped keys a General tab and keeps their rows reachable", () => {
    const form = render([
      { key: "a", type: "string", title: "A" },
      { key: "b", type: "string", title: "B", group: "Права" },
      { key: "c", type: "string", title: "C" },
    ]);
    expect(labels(form)).toEqual(["General", "Права"]);
    expect(names(panels(form)[0] as HTMLElement)).toEqual(["A", "C"]);
    expect(names(panels(form)[1] as HTMLElement)).toEqual(["B"]);
    expect(names(form)).toEqual(["A", "C", "B"]);
    click(tabs(form)[1] as HTMLElement);
    expect(panels(form)[1]?.hidden).toBe(false);
    expect(names(panels(form)[1] as HTMLElement)).toEqual(["B"]);
  });
});
