// Аудит 2026-12-11 (MQ2WO9): состояние настроек/диалогов/трейса/буфера/скиллов.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div id="msgs" class="msgs"></div>
  <div class="overlay" id="overlay"><input id="settingsField" /></div>
  <div id="subOverlay"><div id="subHost"></div><span id="subTitle"></span><button id="closeSub"></button></div>
  <div id="confirmOverlay"></div>
  <button id="skillsBtn" hidden></button>
`);

const g = globalThis as unknown as Record<string, unknown>;

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
i18n.I18N.dicts = {
  en: {
    "web.settings.list_placeholder": "comma-separated values",
    "web.sidebar.detail_metadata": "metadata",
    "web.sidebar.detail_time": "time",
    "web.sidebar.detail_turn": "turn",
    "web.composer.skills_title": "Loaded skills",
    "web.composer.skills_aria": "Loaded skills: {count}",
    "web.composer.skills_note": "next turn",
    "web.dialog.close": "close",
  },
};

const store = await import("../src/modules/webui/assets/js/store.js");
const write = await import("../src/modules/webui/assets/js/settings/write.js");
const subdialog = await import("../src/modules/webui/assets/js/subdialog.js");
const traceRows = await import("../src/modules/webui/assets/js/sidebar/trace-rows.js");
const traceState = await import("../src/modules/webui/assets/js/sidebar/state.js");
const buffer = await import("../src/modules/webui/assets/js/feed/subagent-buffer.js");
const skills = await import("../src/modules/webui/assets/js/session/skills-indicator.js");

describe("settings: config-событие не сносит фокус", () => {
  beforeEach(() => {
    win.document.getElementById("overlay")?.classList.remove("open");
    (win.document.getElementById("settingsField") as HTMLInputElement).value = "";
  });

  it("loadConfig не перерисовывает панель с фокусом внутри", async () => {
    const overlay = win.document.getElementById("overlay") as HTMLElement;
    overlay.classList.add("open");
    const field = win.document.getElementById("settingsField") as HTMLInputElement;
    field.focus();
    let renders = 0;
    write.setWriteHooks({ renderSettings: () => renders++ });
    g.fetch = async (url: string): Promise<Response> =>
      String(url).includes("/api/config")
        ? new Response(JSON.stringify({ config: {}, registry: [], editionPanels: [] }), { status: 200 })
        : new Response("{}", { status: 404 });

    await write.loadConfig();
    expect(renders).toBe(0);

    overlay.classList.remove("open");
    field.blur();
    await write.loadConfig();
    expect(renders).toBe(1);
  });
});

describe("subdialog: guard сбрасывается при закрытии", () => {
  it("guard прошлого диалога не участвует в следующем", () => {
    let calls = 0;
    subdialog.setSubDialogCloseGuard(() => {
      calls++;
      return true;
    });
    subdialog.openSubDialog("one", win.document.createElement("div"));
    subdialog.closeSubDialog();
    expect(calls).toBe(1);

    subdialog.openSubDialog("two", win.document.createElement("div"));
    subdialog.closeSubDialog();
    expect(calls).toBe(1);
    expect(win.document.getElementById("subOverlay")?.classList.contains("open")).toBe(false);
  });
});

describe("trace rows: клавиатурный контракт", () => {
  it("role=button + tabindex, Enter выбирает строку", () => {
    traceState.sb.selected = null;
    const row = traceRows.renderRow({
      id: "row-1",
      kind: "tool",
      name: "bash",
      turn: 1,
      ts: Date.now(),
    });
    expect(row.getAttribute("role")).toBe("button");
    expect(row.tabIndex).toBe(0);

    row.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(row.classList.contains("sel")).toBe(true);
    expect(traceState.sb.selected).toBe("row-1");
  });

  it("Space сворачивает уже выбранную строку", () => {
    traceState.sb.selected = "row-2";
    const row = traceRows.renderRow({ id: "row-2", kind: "tool", name: "bash", turn: 1 });
    const list = win.document.createElement("div");
    list.appendChild(row);
    traceState.sb.listEl = list;
    expect(row.classList.contains("sel")).toBe(true);
    row.dispatchEvent(new win.KeyboardEvent("keydown", { key: " ", bubbles: true }));
    expect(traceState.sb.selected).toBeNull();
    expect(row.classList.contains("sel")).toBe(false);
    traceState.sb.listEl = null;
  });
});

describe("subagent buffer: Set-дедуп и terminal после капа", () => {
  it("terminal end принимается после MAX_EVENTS, дубли отбрасываются", async () => {
    const limit = buffer.MAX_EVENTS;
    for (let i = 1; i <= limit; i++) {
      expect(buffer.mergeEvent({ runId: "cap", seq: i, kind: "text", text: "x" })).toBe(true);
    }
    expect(buffer.mergeEvent({ runId: "cap", seq: limit, kind: "text", text: "dup" })).toBe(false);
    expect(buffer.mergeEvent({ runId: "cap", seq: limit + 1, kind: "text", text: "late" })).toBe(
      false,
    );
    expect(buffer.mergeEvent({ runId: "cap", seq: limit + 1, kind: "end", status: "done" })).toBe(
      true,
    );
    expect(buffer.buf("cap").meta.status).toBe("done");
  });
});

describe("skills indicator: сессионная изоляция и очистка", () => {
  it("не показывает глобальный набор чужой активной сессии", () => {
    skills.applySkillsEvent({ skills: [{ name: "legacy", kind: "global" }] });
    store.session.activeSessionId = "s1";
    skills.applySkillsEvent({ sessionId: "s1", skills: [{ name: "one", kind: "project" }] });
    const host = win.document.getElementById("skillsBtn") as HTMLButtonElement;
    expect(host.hidden).toBe(false);
    expect(host.querySelector(".skills-badge")?.textContent).toBe("1");

    store.session.activeSessionId = "s2";
    skills.applySkillsEvent({ sessionId: "s2", skills: [] });
    expect(host.hidden).toBe(true);

    skills.forgetSkillsSession("s1");
    store.session.activeSessionId = "s1";
    skills.applySkillsEvent({ sessionId: "s1", skills: [] });
    expect(host.hidden).toBe(true);
  });
});

describe("i18n: плейсхолдер списка в обоих словарях", () => {
  it("ключ есть в en и ru", () => {
    for (const locale of ["en", "ru"]) {
      const dict = JSON.parse(
        readFileSync(join(process.cwd(), `src/i18n/${locale}.json`), "utf8"),
      ) as Record<string, string>;
      expect(typeof dict["web.settings.list_placeholder"]).toBe("string");
      expect(dict["web.settings.list_placeholder"].length).toBeGreaterThan(0);
    }
  });
});
