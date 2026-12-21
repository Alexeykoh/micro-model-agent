// Provider request popup UX: role badges, expand/collapse, role filters, search
// with highlight, request time and optional full request details.
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div id="subOverlay">
    <div id="subTitle"></div>
    <div id="subHost"></div>
    <button id="closeSub" type="button"></button>
  </div>`);

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
i18n.I18N.locale = "en";
const DICT = {
  "web.request.title": "Provider request",
  "web.request.chars": "{count} chars",
  "web.request.clipped": "clipped",
  "web.request.clipped_tip": "snapshot cap",
  "web.request.clipped_note": "Snapshot fragment only.",
  "web.request.time": "request time",
  "web.request.details": "Request details",
  "web.request.request_id": "Request ID",
  "web.request.purpose": "Purpose",
  "web.request.model": "Model",
  "web.request.host": "Host",
  "web.request.stream": "Stream",
  "web.request.yes": "yes",
  "web.request.params": "Params",
  "web.request.system_chars": "System chars",
  "web.request.system_clipped": "System clipped",
  "web.request.system_sha": "System SHA-256",
  "web.request.messages_count": "Messages",
  "web.request.clipped_count": "Clipped messages",
  "web.request.tools_count": "Tools",
  "web.request.truncated_field": "Snapshot truncated",
  "web.request.search_ph": "Search request…",
  "web.request.search_clear": "Clear search",
  "web.request.search_count": "{count} matches",
  "web.request.search_empty": "Nothing matches “{query}”.",
  "web.request.filter_all": "all",
  "web.request.filter_empty": "No {role} messages.",
  "web.request.expand_all": "expand all",
  "web.request.collapse_all": "collapse all",
  "web.request.no_messages": "no messages",
  "web.request.tools": "tools ({count})",
  "web.request.messages": "Messages",
  "web.request.truncated": "Snapshot truncated by size.",
  "web.request.copy": "copy JSON",
  "web.request.copied": "copied",
  "web.dlp.title": "Data policy (DLP)",
  "web.dlp.total": "Redacted values: {count}",
};
i18n.I18N.dicts = { en: DICT };

const popup = await import("../src/modules/webui/assets/js/sidebar/request-popup.js");
popup.initRequestPopup();

const LONG = "L".repeat(1200) + "\nsecond line";
const request = {
  ts: "2026-12-21T17:45:12.000Z",
  requestId: "req_abc_1",
  purpose: "agent",
  providerHost: "api.example.test",
  model: "deepseek-v4.1-flash",
  stream: true,
  params: { maxTokens: 8192, temperature: 0.2 },
  system: "You are a helpful agent.",
  systemChars: 24,
  systemSha256: "abcdef0123456789",
  messages: [
    { role: "user", text: "TASK: inspect src/app.ts please" },
    { role: "assistant", text: LONG },
    { role: "tool", text: "file content with needle inside", clipped: true },
  ],
  tools: [
    { name: "read_file", description: "reads files from disk" },
    { name: "bash", description: "runs commands" },
  ],
  truncated: true,
};

const host = () => document.getElementById("subHost") as HTMLElement;

beforeEach(() => {
  host().textContent = "";
});

describe("provider request popup UX", () => {
  it("показывает роль-бейджи с иконками, время и детали запроса по запросу", () => {
    popup.openRequestDialog(request);
    const root = host();
    const badges = root.querySelectorAll<HTMLElement>(".req-role-badge");
    expect(badges.length).toBeGreaterThanOrEqual(4);
    const roles = [...badges].map((b) => b.getAttribute("data-role"));
    expect(roles).toContain("user");
    expect(roles).toContain("assistant");
    expect(roles).toContain("tool");
    const sysBadge = root.querySelector<HTMLElement>(".req-sys-card .req-role-badge");
    expect(sysBadge?.classList.contains("role-system")).toBe(true);
    expect(sysBadge?.getAttribute("data-role")).toBe("system");
    for (const badge of badges) expect(badge.querySelector("svg")).not.toBeNull();

    const time = root.querySelector<HTMLElement>(".req-time");
    expect(time?.textContent).toMatch(/2026-12-21 \d{2}:\d{2}:\d{2}/);
    const details = root.querySelector<HTMLDetailsElement>("details.req-details");
    expect(details).not.toBeNull();
    expect(details?.open).toBe(false);
    expect(details?.textContent).toContain("Request details");
    details!.open = true;
    expect(details?.textContent).toContain("req_abc_1");
    expect(details?.textContent).toContain("agent");
    expect(details?.textContent).toContain("api.example.test");
    expect(details?.textContent).toContain("maxTokens");
    expect(details?.textContent).toContain("abcdef0123456789");
    expect(details?.textContent).toContain("Snapshot truncated");
  });

  it("сворачивает длинные сообщения, разворачивает по клику и умеет все сразу", () => {
    popup.openRequestDialog(request);
    const root = host();
    const shortMsg = root.querySelector<HTMLElement>('.req-msg[data-idx="0"]')!;
    const longMsg = root.querySelector<HTMLElement>('.req-msg[data-idx="1"]')!;
    // Короткое раскрыто, длинное — свёрнуто с превью.
    expect(shortMsg.querySelector<HTMLElement>(".req-msg-body")?.hidden).toBe(false);
    expect(longMsg.querySelector<HTMLElement>(".req-msg-body")?.hidden).toBe(true);
    expect(longMsg.querySelector<HTMLElement>(".req-preview")?.textContent).toContain("LLLL");
    expect(longMsg.querySelector<HTMLElement>(".req-msg-head")?.getAttribute("aria-expanded")).toBe("false");

    longMsg.querySelector<HTMLButtonElement>(".req-msg-head")!.click();
    const reopened = root.querySelector<HTMLElement>('.req-msg[data-idx="1"]')!;
    expect(reopened.querySelector<HTMLElement>(".req-msg-body")?.hidden).toBe(false);
    expect(reopened.querySelector(".req-preview")).toBeNull();
    expect(reopened.querySelector(".req-text")?.textContent).toContain("second line");
    reopened.querySelector<HTMLButtonElement>(".req-msg-head")!.click();

    const expandAll = root.querySelector<HTMLButtonElement>(".req-expand-all")!;
    expect(expandAll.hidden).toBe(false);
    expect(expandAll.textContent).toBe("expand all");
    expandAll.click();
    let bodies = [...root.querySelectorAll<HTMLElement>(".req-msg .req-msg-body")];
    expect(bodies.every((b) => b.hidden === false)).toBe(true);
    const collapseAll = root.querySelector<HTMLButtonElement>(".req-expand-all")!;
    expect(collapseAll.textContent).toBe("collapse all");
    collapseAll.click();
    bodies = [...root.querySelectorAll<HTMLElement>(".req-msg .req-msg-body")];
    expect(bodies.every((b) => b.hidden === true)).toBe(true);
  });

  it("честно помечает обрезанное сообщение снимком", () => {
    popup.openRequestDialog(request);
    const root = host();
    const clipped = root.querySelector<HTMLElement>('.req-msg[data-idx="2"]')!;
    const badge = clipped.querySelector<HTMLElement>(".req-clip");
    expect(badge?.textContent).toBe("clipped");
    expect(badge?.title).toBe("snapshot cap");
    clipped.querySelector<HTMLButtonElement>(".req-msg-head")!.click();
    const reopened = root.querySelector<HTMLElement>('.req-msg[data-idx="2"]')!;
    expect(reopened.querySelector(".req-clip-note")?.textContent).toContain("Snapshot fragment only");
  });

  it("фильтрует сообщения по роли и показывает system-промпт отдельно", () => {
    popup.openRequestDialog(request);
    const root = host();
    const chip = (role: string) =>
      root.querySelector<HTMLButtonElement>(`.req-chip-btn[data-role="${role}"]`)!;
    expect(chip("all").textContent).toContain("3");
    expect(chip("user").textContent).toContain("1");
    expect(chip("assistant").textContent).toContain("1");
    expect(chip("tool").textContent).toContain("1");
    expect(chip("system").querySelector(".req-role-badge")).not.toBeNull();

    chip("user").click();
    expect([...root.querySelectorAll<HTMLElement>(".req-msg")].map((m) => m.dataset.role)).toEqual(["user"]);
    expect(root.querySelector(".req-sys-card")).toBeNull();

    root.querySelector<HTMLButtonElement>('.req-chip-btn[data-role="system"]')!.click();
    expect(root.querySelector(".req-sys-card")?.textContent).toContain("You are a helpful agent.");
    expect(root.querySelectorAll(".req-msg").length).toBe(0);

    root.querySelector<HTMLButtonElement>('.req-chip-btn[data-role="all"]')!.click();
    expect(root.querySelectorAll(".req-msg").length).toBe(3);
    expect(root.querySelector(".req-sys-card")).not.toBeNull();
  });

  it("ищет по сообщениям с подсветкой, раскрывает найденное и фильтрует тулы", () => {
    popup.openRequestDialog(request);
    const root = host();
    const input = root.querySelector<HTMLInputElement>(".req-search")!;
    const type = (value: string): void => {
      input.value = value;
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    };
    type("needle");
    expect([...root.querySelectorAll<HTMLElement>(".req-msg")].map((m) => m.dataset.role)).toEqual(["tool"]);
    const toolMsg = root.querySelector<HTMLElement>('.req-msg[data-role="tool"]')!;
    expect(toolMsg.querySelector<HTMLElement>(".req-msg-body")?.hidden).toBe(false);
    expect(toolMsg.querySelector(".req-search-hit")?.textContent).toBe("needle");
    expect(root.querySelector(".req-search-count")?.textContent).toContain("1");
    expect(root.querySelector(".req-sys-card")).toBeNull();

    type("files");
    expect(root.querySelectorAll(".req-msg").length).toBe(0);
    const tools = root.querySelector<HTMLDetailsElement>("details.req-tools");
    expect(tools?.open).toBe(true);
    expect(tools?.textContent).toContain("read_file");
    expect(tools?.textContent).not.toContain("runs commands");

    type("zzzz");
    expect(root.querySelector(".req-empty")?.textContent).toContain("zzzz");
    expect(root.querySelector(".req-empty")?.hasAttribute("hidden")).toBe(false);
    root.querySelector<HTMLButtonElement>(".req-search-clear")!.click();
    expect(input.value).toBe("");
    expect(root.querySelectorAll(".req-msg").length).toBe(3);
  });

  it("открывает окно «Политика данных (DLP)» из запроса при наличии сводки хода", () => {
    const summary = { total: 1, stats: { path: 1 }, kinds: {}, targets: [], hits: [] };
    popup.openRequestDialog(request, { egress: summary });
    const btn = host().querySelector<HTMLButtonElement>(".req-dlp-open");
    expect(btn?.textContent).toBe("Data policy (DLP)");
    btn!.click();
    expect(document.getElementById("subTitle")?.textContent).toBe("Data policy (DLP)");
    expect(host().textContent).toContain("Redacted values: 1");
  });

  it("ищет по system-промпту и очищает поиск по Escape", () => {
    popup.openRequestDialog(request);
    const root = host();
    const input = root.querySelector<HTMLInputElement>(".req-search")!;
    input.value = "helpful";
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
    const sys = root.querySelector(".req-sys-card");
    expect(sys?.textContent).toContain("You are a helpful agent.");
    expect(sys?.querySelector(".req-search-hit")?.textContent).toBe("helpful");
    expect(root.querySelectorAll(".req-msg").length).toBe(0);
    input.dispatchEvent(new win.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(input.value).toBe("");
    expect(root.querySelectorAll(".req-msg").length).toBe(3);
  });
});
