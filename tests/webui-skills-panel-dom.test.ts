// Фронтенд-гвард панели «Навыки»: встроенные скиллы отделены от внешних
// секциями и помечены бейджем (спека `2026-11-10-skills-panel-builtin-design.md`).
import { describe, it, expect } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`<div id="msgs"></div><div data-panel="skills"></div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.settings.skills_section_builtin": "built-in",
    "web.settings.skills_section_external": "external",
    "web.settings.skills_builtin": "built-in",
    "web.settings.available": "available",
    "web.settings.enabled": "enabled",
    "web.settings.skills_enable": "enable",
    "web.settings.skills_disable": "disable",
    "web.settings.skills_toggle_failed": "could not update skill",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const panel = await import("../src/modules/webui/assets/js/settings/panels-skills.js");

function sections(): string[] {
  return [...win.document.querySelectorAll(".skill-section")].map((e) => e.textContent || "");
}
function items(): Element[] {
  return [...win.document.querySelectorAll(".skill-item")];
}

describe("фронтенд: группировка панели навыков", () => {
  it("встроенные и внешние — отдельные секции; у встроенного есть бейдж", () => {
    store.settings.skills = [
      { name: "alpha", kind: "builtin", enabled: false },
      { name: "beta", kind: "global", enabled: false },
      { name: "gamma", kind: "project", enabled: true },
    ];
    panel.renderSkillsPanel();
    expect(sections()).toEqual(["built-in", "external"]);
    const all = items();
    expect(all).toHaveLength(3);
    expect(all[0].querySelector(".name")?.textContent).toBe("alpha");
    expect(all[0].querySelector(".skill-badge")?.textContent).toBe("built-in");
    expect(all[1].querySelector(".skill-badge")).toBeNull();
  });

  it("без встроенных — только секция внешних, бейджей нет", () => {
    store.settings.skills = [{ name: "beta", kind: "global" }];
    panel.renderSkillsPanel();
    expect(sections()).toEqual(["external"]);
    expect(win.document.querySelector(".skill-badge")).toBeNull();
  });

  it("показывает тумблер и шлёт sessionId активной вкладки", async () => {
    store.session.activeSessionId = "ses_x";
    store.settings.skills = [{ name: "alpha", kind: "builtin", enabled: false }];
    panel.renderSkillsPanel();
    const btn = win.document.querySelector(".skill-toggle") as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.getAttribute("aria-pressed")).toBe("false");
    expect(btn.textContent).toBe("enable");

    const g = globalThis as Record<string, unknown>;
    const original = g.fetch;
    let captured: { url: string; init: RequestInit } | null = null;
    g.fetch = async (url: string, init: RequestInit) => {
      captured = { url: String(url), init };
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };
    try {
      btn.click();
      for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
    } finally {
      g.fetch = original;
      store.session.activeSessionId = null;
    }
    expect(captured?.url).toBe("/api/skills/alpha");
    expect(captured?.init.method).toBe("POST");
    expect(JSON.parse(String(captured?.init.body))).toEqual({ enabled: true, sessionId: "ses_x" });
    expect(store.settings.skills?.[0]?.enabled).toBe(true);
    expect(win.document.querySelector(".skill-toggle")?.textContent).toBe("disable");
  });
});
