// Trace tab UX: search/filter toolbar, per-kind icons and colors, turn header
// counts, request row summary and copy buttons in the detail pane.
import { describe, it, expect, beforeEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";

const win = setupHappyDom(`
  <div class="sb" data-sid="S1">
    <div class="sb-pane" id="pane-trace">
      <div class="trace-main">
        <div class="trace-head">
          <button class="linkbtn trace-top" type="button" id="traceTopBtn" hidden></button>
          <button class="linkbtn" type="button" id="tracePromptBtn"></button>
        </div>
        <div class="trace-toolbar">
          <div class="trace-search-wrap">
            <input class="trace-search" id="traceSearch" type="search" />
            <button class="linkbtn trace-search-clear" id="traceClear" type="button" hidden>✕</button>
          </div>
          <div class="trace-filters" id="traceFilters"></div>
          <span class="trace-count" id="traceCount"></span>
        </div>
        <div class="trace-list" id="traceList"></div>
      </div>
      <div class="trc-detail" id="traceDetail" hidden>
        <div class="detail-h"><span id="detailGlyph"></span><span id="detailTitle"></span><button id="detailClose" type="button"></button></div>
        <div class="detail-b" id="detailBody"></div>
      </div>
    </div>
  </div>`);

const DICT: Record<string, string> = {
  "web.sidebar.trace_empty": "no events yet",
  "web.sidebar.trace_turn": "turn {n}",
  "web.sidebar.trace_turn_count": "{count} events",
  "web.sidebar.trace_req_meta": "{model} · {count} messages",
  "web.sidebar.trace_text": "composing… {count} chars",
  "web.sidebar.trace_reasoning": "thinking… {count} chars",
  "web.sidebar.trace_log": "log · {level}",
  "web.sidebar.trace_plan": "plan update",
  "web.sidebar.trace_status": "status",
  "web.sidebar.trace_error": "error",
  "web.sidebar.trace_search_ph": "Search trace…",
  "web.sidebar.trace_search_clear": "Clear search",
  "web.sidebar.trace_filter_all": "all",
  "web.sidebar.trace_filter_tools": "tools",
  "web.sidebar.trace_filter_model": "model",
  "web.sidebar.trace_filter_problems": "problems",
  "web.sidebar.trace_filter_dlp": "DLP",
  "web.sidebar.trace_filter_other": "other",
  "web.dlp.title": "Data policy (DLP)",
  "web.dlp.total": "Redacted values: {count}",
  "web.sidebar.trace_search_count": "{shown} of {total}",
  "web.sidebar.trace_count": "{count} events",
  "web.sidebar.trace_no_match": "Nothing matches the filter or search.",
  "web.sidebar.trace_reset": "reset filters",
  "web.request.row": "request",
  "web.sidebar.detail_metadata": "Metadata",
  "web.sidebar.detail_status": "Status",
  "web.sidebar.detail_ok": "ok",
  "web.sidebar.detail_fail": "failed",
  "web.sidebar.detail_duration": "Duration",
  "web.sidebar.detail_time": "Time",
  "web.sidebar.detail_turn": "Turn",
  "web.sidebar.detail_arguments": "Arguments",
  "web.sidebar.detail_output": "Output",
  "web.sidebar.detail_copy": "copy",
  "web.sidebar.detail_copied": "copied",
  "web.sidebar.detail_back": "back to trace",
};

const i18n = await import("../src/modules/webui/assets/js/i18n.js");
const { sb } = await import("../src/modules/webui/assets/js/sidebar/state.js");
const trace = await import("../src/modules/webui/assets/js/sidebar/trace.js");
const filter = await import("../src/modules/webui/assets/js/sidebar/trace-filter.js");
const egress = await import("../src/modules/webui/assets/js/feed/egress.js");

const list = () => document.getElementById("traceList") as HTMLElement;
const rows = () => [...list().querySelectorAll<HTMLElement>(".trc")];
const rowTexts = (): string[] => rows().map((r) => r.textContent || "");
const chip = (group: string) =>
  document.querySelector<HTMLButtonElement>(`.trace-chip[data-group="${group}"]`)!;

function mount(): void {
  i18n.I18N.locale = "en";
  i18n.I18N.dicts = { en: DICT };
  sb.el = document.querySelector(".sb") as HTMLElement;
  sb.listEl = list();
  sb.detailEl = document.getElementById("traceDetail");
  sb.detailGlyph = document.getElementById("detailGlyph");
  sb.detailTitle = document.getElementById("detailTitle");
  sb.detailBody = document.getElementById("detailBody");
  sb.trace = [];
  sb.selected = null;
  sb.turn = 1;
  sb.seq = 0;
  sb.nodeById.clear();
  sb.callIndex.clear();
  sb.headerByTurn.clear();
  sb.textEntry = null;
  sb.reasonEntry = null;
  filter.resetTraceFilter();
  list().innerHTML = "";
  trace.initTraceToolbarUi();
  trace.renderList();
}

function seed(): void {
  trace.sidebarTraceEvent("tool_start", { toolCallId: "c1", name: "grep", args: { q: "needle" } });
  trace.sidebarTraceEvent("tool_end", {
    toolCallId: "c1",
    name: "grep",
    success: true,
    durationMs: 42,
    output: "found needle here",
  });
  trace.sidebarTraceEvent("llm_request", {
    request: { model: "deepseek-v4.1-flash", messages: [{ role: "user", text: "hi" }], purpose: "agent", params: {} },
  });
  trace.sidebarTraceEvent("text", { chunk: "answer text" });
  trace.sidebarTraceEvent("error", { message: "boom failed" });
  trace.sidebarTraceEvent("log", { text: "warn message", level: "warn" });
  trace.sidebarTraceEvent("log", { text: "info message", level: "info" });
}

beforeEach(() => {
  mount();
});

describe("trace tab UX", () => {
  it("рисует иконки типов, счётчик событий и сводку строки запроса", () => {
    seed();
    expect(rows()).toHaveLength(6);
    for (const row of rows()) expect(row.querySelector(".g svg")).not.toBeNull();

    const requestRow = rows().find((r) => r.dataset.kind === "request")!;
    expect(requestRow.classList.contains("request")).toBe(true);
    expect(requestRow.textContent).toContain("deepseek-v4.1-flash · 1 messages");
    const header = list().querySelector<HTMLElement>(".trace-turn")!;
    expect(header.textContent).toContain("turn 1");
    expect(header.textContent).toContain("6 events");
    expect(document.getElementById("traceCount")?.textContent).toBe("6 events");
  });

  it("фильтрует по группам с чипами и счётчиками", () => {
    seed();
    for (const group of ["all", "tools", "model", "problems", "other"]) {
      expect(chip(group).querySelector("svg")).not.toBeNull();
    }
    expect(chip("all").textContent).toContain("6");
    expect(chip("tools").textContent).toContain("1");
    expect(chip("model").textContent).toContain("2");
    expect(chip("problems").textContent).toContain("2");
    expect(chip("other").textContent).toContain("1");

    chip("tools").click();
    expect(rows()).toHaveLength(1);
    expect(rows()[0].dataset.kind).toBe("tool");
    expect(document.getElementById("traceCount")?.textContent).toBe("1 of 6");
    expect(list().querySelector(".trace-turn")).not.toBeNull();

    chip("problems").click();
    expect(rows()).toHaveLength(2);
    expect(rowTexts().join(" ")).toContain("boom failed");
    expect(rowTexts().join(" ")).toContain("warn message");
    expect(document.getElementById("traceCount")?.textContent).toBe("2 of 6");

    chip("all").click();
    expect(rows()).toHaveLength(6);
  });

  it("ищет по строкам, показывает пустое состояние и сбрасывает фильтры", () => {
    seed();
    const input = document.getElementById("traceSearch") as HTMLInputElement;
    const type = (value: string): void => {
      input.value = value;
      input.dispatchEvent(new win.Event("input", { bubbles: true }));
    };
    type("needle");
    expect(rows()).toHaveLength(1);
    expect(rows()[0].dataset.kind).toBe("tool");
    expect(document.getElementById("traceClear")?.hidden).toBe(false);
    expect(document.getElementById("traceCount")?.textContent).toBe("1 of 6");

    type("zzz-nothing");
    expect(rows()).toHaveLength(0);
    const empty = list().querySelector<HTMLElement>(".trace-empty")!;
    expect(empty.textContent).toContain("Nothing matches the filter or search.");
    empty.querySelector<HTMLButtonElement>(".trace-reset")!.click();
    expect(input.value).toBe("");
    expect(document.getElementById("traceClear")?.hidden).toBe(true);
    expect(rows()).toHaveLength(6);
  });

  it("живые строки и смена заголовка хода уважают активный фильтр", () => {
    seed();
    chip("other").click();
    expect(rows()).toHaveLength(1);
    trace.sidebarTraceEvent("tool_start", { toolCallId: "c2", name: "bash", args: {} });
    expect(rows()).toHaveLength(1);
    trace.sidebarTraceEvent("log", { text: "fresh info", level: "info" });
    expect(rows()).toHaveLength(2);
    expect(rowTexts().join(" ")).toContain("fresh info");
    expect(document.getElementById("traceCount")?.textContent).toBe("2 of 8");
    expect(list().querySelector(".trace-turn")?.textContent).toContain("2 events");
  });

  it("строка egress_turn открывает окно «Политика данных (DLP)»", () => {
    const summary = {
      total: 2,
      stats: { path: 2 },
      kinds: { path: ["windows-abs"] },
      targets: [],
      hits: [],
    };
    trace.appendLogEntry({ type: "egress_turn", ts: "2026-12-21T17:00:00Z", egress: summary });
    const row = rows().find((r) => r.dataset.kind === "dlp");
    expect(row).toBeDefined();
    expect(row?.querySelector(".g svg")).not.toBeNull();
    expect(row?.textContent).toContain("Data policy (DLP)");
    expect(row?.textContent).toContain("Redacted values: 2");
    expect(chip("dlp").textContent).toContain("1");
    row!.click();
    expect(egress.lastEgressSummary()).toEqual(summary);
  });

  it("в деталях тула есть копирование аргументов и вывода", () => {
    seed();
    const toolRow = rows().find((r) => r.dataset.kind === "tool")!;
    toolRow.click();
    const detail = document.getElementById("traceDetail") as HTMLElement;
    expect(detail.hidden).toBe(false);
    const pane = document.getElementById("pane-trace") as HTMLElement;
    expect(pane.classList.contains("trace-detail-open")).toBe(true);
    const back = document.getElementById("detailClose") as HTMLElement;
    expect(back.textContent).toBe("← back to trace");
    expect(back.title).toBe("back to trace");
    const body = document.getElementById("detailBody") as HTMLElement;
    expect(body.textContent).toContain("Arguments");
    expect(body.textContent).toContain("found needle here");
    const copy = [...body.querySelectorAll<HTMLButtonElement>(".detail-copy")];
    expect(copy).toHaveLength(2);
    expect(body.querySelectorAll(".detail-code-wrap .code").length).toBe(2);
    copy[0].click();
    expect(copy[0].textContent).toBe("copied");
    // Возврат «← к трассировке» выводит деталь и возвращает полный список.
    trace.collapseDetail();
    expect(detail.hidden).toBe(true);
    expect(pane.classList.contains("trace-detail-open")).toBe(false);
  });
});
