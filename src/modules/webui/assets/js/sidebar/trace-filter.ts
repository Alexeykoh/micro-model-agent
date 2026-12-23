// Trace toolbar state: search query, kind-group filters and their DOM chip
// strip. Pure matching lives here so live row insertion (`trace-buffer.ts`)
// and full rebuilds (`trace.ts`) use the same predicate.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import { rowLabel, isWarn, tracePlural } from "./trace-labels.js";
import type { TraceEntry } from "./state.js";

export type TraceGroup = "all" | "tools" | "model" | "problems" | "dlp" | "other";
const GROUPS: TraceGroup[] = ["all", "tools", "model", "problems", "dlp", "other"];
const GROUP_ICON: Record<TraceGroup, string> = {
  all: "list-checks",
  tools: "wrench",
  model: "bot",
  problems: "triangle-alert",
  dlp: "shield",
  other: "info",
};

let activeFilter: TraceGroup = "all";
let activeQuery = "";
let searchEl: HTMLInputElement | null = null;
let clearEl: HTMLElement | null = null;
let filtersEl: HTMLElement | null = null;
let countEl: HTMLElement | null = null;
let boundSearch: HTMLInputElement | null = null;
let onChange: (() => void) | null = null;

/** Группа фильтра для строки Trace. */
export function traceGroupOf(entry: TraceEntry): Exclude<TraceGroup, "all"> {
  switch (entry.kind) {
    case "tool":
    case "tool_fail":
      return "tools";
    case "request":
    case "text":
    case "reasoning":
    case "usage":
      return "model";
    case "dlp":
      return "dlp";
    case "error":
    case "claim":
      return "problems";
    case "log":
      return entry.level === "warn" || entry.level === "error" ? "problems" : "other";
    case "critic":
      return entry.status === "critical" || entry.status === "error" ? "problems" : "other";
    default:
      return isWarn(entry) ? "problems" : "other";
  }
}

function searchText(entry: TraceEntry): string {
  const parts: string[] = [
    rowLabel(entry),
    String(entry.name ?? ""),
    String(entry.text ?? ""),
    String(entry.message ?? ""),
    String(entry.phase ?? ""),
    String(entry.status ?? ""),
    String(entry.source ?? ""),
    String(entry.level ?? ""),
  ];
  if (entry.args && typeof entry.args === "object") {
    try {
      parts.push(JSON.stringify(entry.args));
    } catch {
      /* cyclic args из плагина — поиск просто без них */
    }
  }
  if (typeof entry.output === "string") parts.push(entry.output);
  if (Array.isArray(entry.steps)) {
    for (const step of entry.steps) {
      if (step && typeof step === "object" && typeof step.text === "string") parts.push(step.text);
    }
  }
  return parts.join("\n").toLowerCase();
}

export function traceFilter(): TraceGroup {
  return activeFilter;
}

export function traceQuery(): string {
  return activeQuery;
}

export function matchesTrace(entry: TraceEntry): boolean {
  if (activeFilter !== "all" && traceGroupOf(entry) !== activeFilter) return false;
  const q = activeQuery.trim().toLowerCase();
  if (!q) return true;
  return searchText(entry).includes(q);
}

function notify(): void {
  onChange?.();
}

export function setTraceFilter(group: TraceGroup): void {
  activeFilter = group;
  notify();
}

export function setTraceQuery(value: string): void {
  activeQuery = value;
  if (searchEl && searchEl.value !== value) searchEl.value = value;
  if (clearEl) clearEl.hidden = !value;
  notify();
}

/** Сбросить поиск и фильтр (смена сессии или кнопка «сбросить»). */
export function resetTraceFilter(): void {
  activeFilter = "all";
  activeQuery = "";
  if (searchEl) searchEl.value = "";
  if (clearEl) clearEl.hidden = true;
}

export function resetTraceAndNotify(): void {
  resetTraceFilter();
  notify();
}

/** Синхронизировать подписи, чипы и счётчик с текущим буфером. */
export function syncTraceToolbar(entries: TraceEntry[]): void {
  if (!searchEl) return;
  const searchLabel = t("web.sidebar.trace_search_ph");
  searchEl.placeholder = searchLabel;
  searchEl.setAttribute("aria-label", searchLabel);
  if (clearEl) {
    clearEl.title = t("web.sidebar.trace_search_clear");
    clearEl.setAttribute("aria-label", t("web.sidebar.trace_search_clear"));
    clearEl.hidden = !activeQuery;
  }
  const counts: Record<TraceGroup, number> = { all: 0, tools: 0, model: 0, problems: 0, dlp: 0, other: 0 };
  for (const entry of entries) {
    counts.all += 1;
    counts[traceGroupOf(entry)] += 1;
  }
  if (filtersEl) {
    filtersEl.textContent = "";
    for (const group of GROUPS) {
      if (group !== "all" && counts[group] === 0) continue;
      const chip = el("button", "trace-chip" + (activeFilter === group ? " on" : ""));
      chip.type = "button";
      chip.setAttribute("data-group", group);
      chip.setAttribute("aria-pressed", String(activeFilter === group));
      chip.appendChild(icon(GROUP_ICON[group]));
      chip.appendChild(el("span", "", t("web.sidebar.trace_filter_" + group)));
      chip.appendChild(el("span", "trace-chip-count", String(counts[group])));
      chip.addEventListener("click", () => setTraceFilter(group));
      filtersEl.appendChild(chip);
    }
  }
  if (countEl) {
    const active = activeFilter !== "all" || activeQuery.trim().length > 0;
    countEl.textContent = active
      ? t("web.sidebar.trace_search_count", {
          shown: entries.filter(matchesTrace).length,
          total: entries.length,
        })
      : tracePlural("web.sidebar.trace_count", entries.length);
  }
}

/** Монтирует обработчики тулбара; без разметки (старые тесты) — no-op. */
export function initTraceToolbar(cb: () => void): void {
  onChange = cb;
  searchEl = document.getElementById("traceSearch") as HTMLInputElement | null;
  clearEl = document.getElementById("traceClear");
  filtersEl = document.getElementById("traceFilters");
  countEl = document.getElementById("traceCount");
  if (!searchEl) return;
  searchEl.value = activeQuery;
  if (boundSearch !== searchEl) {
    boundSearch = searchEl;
    searchEl.addEventListener("input", () => {
      activeQuery = searchEl?.value ?? "";
      if (clearEl) clearEl.hidden = !activeQuery;
      notify();
    });
    searchEl.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && activeQuery) {
        ev.preventDefault();
        setTraceQuery("");
      }
    });
  }
  if (clearEl && !clearEl.dataset.bound) {
    clearEl.dataset.bound = "1";
    clearEl.addEventListener("click", () => setTraceQuery(""));
  }
  syncTraceToolbar([]);
}
