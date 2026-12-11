// Guard: вкладка «Плагины» показывает только плагины. Системные хуки модулей
// (execution/lsp-check/session/indexer …) скрыты: это часть харнесса, а не
// пользовательские плагины; их тумблеров в UI быть не должно.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div id="body"></div>
  <div id="saveIndicator"></div>
  <div class="overlay overlay-nested" id="subOverlay">
    <div class="modal">
      <div class="modal-top"><span id="subTitle"></span><button id="closeSub"></button></div>
      <div class="modal-body" id="subHost"></div>
    </div>
  </div>
`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "ru";
i18n.I18N.dicts = {
  ru: {
    "web.plugins.summary": "включено {active} · выключено {off}",
    "web.plugins.core_hidden": "встроенных модулей харнесса: {count} — они не плагины и не отключаются",
    "web.plugins.empty": "Плагинов нет.",
    "web.plugins.badge_builtin": "builtin",
    "web.plugins.enable": "включить плагин",
    "web.plugins.disable": "выключить плагин",
    "web.plugins.no_description": "",
    "web.settings.plugin_settings_open": "настройки плагина",
    "web.settings.plugin_settings_title": 'настройки "{name}"',
    "web.settings.plugin_settings_empty": "у плагина нет настроек",
    "web.settings.plugin_settings_failed": "не удалось открыть настройки",
    "web.dialog.close": "закрыть",
  },
};

const state = await import("../src/modules/webui/assets/js/sidebar/state.js");
const sidebar = await import("../src/modules/webui/assets/js/sidebar/plugins.js");

function row(name: string, extra: Record<string, unknown> = {}) {
  return {
    name,
    enabled: true,
    builtin: true,
    system: false,
    draft: false,
    source: "builtin",
    provides: { tools: [], hooks: [] },
    permissions: [],
    warnings: [],
    ...extra,
  };
}

describe("вкладка «Плагины»: системные модули скрыты", () => {
  it("не рисует строку и тумблер для system, показывает пользовательские", () => {
    state.sb.plugins.bodyEl = win.document.querySelector("#body") as HTMLElement;
    state.sb.plugins.loaded = true;
    state.sb.plugins.unavailable = false;
    state.sb.plugins.failures = [];
    state.sb.plugins.records = [
      row("execution", { system: true }),
      row("session", { system: true }),
      row("notify"),
    ];

    sidebar.renderPlugins();

    const names = [...state.sb.plugins.bodyEl.querySelectorAll(".plg-name")].map((n) => n.textContent);
    expect(names).toEqual(["notify"]);
    expect(state.sb.plugins.bodyEl.querySelectorAll(".toggle").length).toBe(1);
    expect(state.sb.plugins.bodyEl.textContent).toContain("встроенных модулей харнесса: 2");
  });
});

describe("вкладка «Плагины»: кнопка настроек в попапе", () => {
  const originalFetch = globalThis.fetch;
  let settingsCalls: string[] = [];
  let settingsOk = true;

  beforeEach(() => {
    settingsCalls = [];
    settingsOk = true;
    globalThis.fetch = async (input: string | URL | Request): Promise<Response> => {
      const path = String(input);
      if (path.includes("/settings")) {
        settingsCalls.push(path);
        return new Response(
          JSON.stringify(settingsOk ? { ok: true, schema: [], values: {} } : { ok: false }),
          {
            status: settingsOk ? 200 : 500,
            headers: { "content-type": "application/json" },
          },
        );
      }
      return new Response("{}", { status: 404 });
    };
    state.sb.plugins.bodyEl = win.document.querySelector("#body") as HTMLElement;
    state.sb.plugins.loaded = true;
    state.sb.plugins.unavailable = false;
    state.sb.plugins.failures = [];
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  function showPopup(hasSettings: boolean): HTMLElement {
    state.sb.plugins.records = [row("settings-plugin", { hasSettings })];
    sidebar.renderPlugins();
    const rowEl = state.sb.plugins.bodyEl.querySelector(".plg-row") as HTMLElement;
    rowEl.click();
    return win.document.getElementById("subHost") as HTMLElement;
  }

  it("показывает кнопку настроек только при hasSettings=true", () => {
    const withSettings = showPopup(true);
    const chip = withSettings.querySelector("button.plugin-btn");
    expect(chip).toBeTruthy();
    expect(chip?.textContent).toContain("настройки плагина");

    const withoutSettings = showPopup(false);
    expect(withoutSettings.querySelector("button.plugin-btn")).toBeNull();
  });

  it("клик по кнопке тянет /settings и открывает поддиалог настроек", async () => {
    const host = showPopup(true);
    (host.querySelector("button.plugin-btn") as HTMLElement).click();
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));

    expect(settingsCalls).toEqual(["/api/plugins/settings-plugin/settings"]);
    expect(win.document.getElementById("subOverlay")?.classList.contains("open")).toBe(true);
    expect(win.document.getElementById("subTitle")?.textContent).toBe('настройки "settings-plugin"');
    expect(win.document.getElementById("subHost")?.querySelector(".pform")).toBeTruthy();
  });

  it("показывает ошибку, если /settings не ответил", async () => {
    settingsOk = false;
    const host = showPopup(true);
    (host.querySelector("button.plugin-btn") as HTMLElement).click();
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));

    expect(settingsCalls).toEqual(["/api/plugins/settings-plugin/settings"]);
    expect(win.document.getElementById("subHost")?.querySelector(".pform")).toBeNull();
    expect(win.document.getElementById("saveIndicator")?.textContent).toContain(
      "не удалось открыть настройки",
    );
  });
});
