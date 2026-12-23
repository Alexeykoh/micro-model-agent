// Rendering of a single Trace row: glyph, label, args, duration and stamp, plus
// the row click contract (detail pane / request popup). Split out of `trace.ts`.
import { el, icon } from "../dom.js";
import { t } from "../i18n.js";
import { categoryOf, argText, formatMs } from "../format.js";
import { formatDuration } from "../duration.js";
import type { Dict } from "../core/store/types.js";
import { sb, type TraceEntry } from "./state.js";
import { isWarn, rowLabel, tracePlural } from "./trace-labels.js";
import { renderDetail } from "./trace-detail.js";
import { openRequestDialog } from "./request-popup.js";
import { openDlpDialog } from "../feed/egress.js";

const TOOL_ICON: Record<string, string> = {
  recon: "eye",
  mutate: "file-text",
  execute: "terminal",
  meta: "wrench",
};

function catClass(kind: string, name: string): string {
  if (kind === "tool" || kind === "tool_fail") return categoryOf(name);
  if (kind === "phase") return "phase";
  if (kind === "reasoning") return "reasoning";
  if (kind === "request") return "request";
  if (kind === "text") return "text";
  if (kind === "error" || kind === "claim") return "error";
  if (kind === "question") return "question";
  if (kind === "dlp") return "dlp";
  return "meta";
}

/** Lucide-иконка по типу строки: тулы — по категории, остальные — по kind. */
export function rowIcon(entry: TraceEntry): string {
  switch (entry.kind) {
    case "tool":
    case "tool_fail":
      return TOOL_ICON[categoryOf(String(entry.name ?? ""))] ?? "wrench";
    case "request":
      return "plug";
    case "dlp":
      return "shield";
    case "text":
      return "bot";
    case "reasoning":
      return "bulb";
    case "phase":
      return "activity";
    case "plan":
      return "list-checks";
    case "question":
      return "info";
    case "error":
    case "claim":
      return "circle-alert";
    case "log":
      return isWarn(entry) ? "triangle-alert" : "info";
    case "status":
      return "info";
    case "retract":
      return "undo";
    case "index":
      return "folder-tree";
    case "critic":
      return entry.status === "critical" || entry.status === "error" ? "circle-alert" : "shield";
    case "compaction":
      return "refresh";
    case "probe":
      return "activity";
    case "usage":
      return "ruler";
    case "audit":
      return "shield";
    case "output":
      return "file-text";
    case "gate":
      return "ruler";
    default:
      return "wrench";
  }
}

/** Wall-clock `HH:MM:SS` for a trace row (U15). */
function clock(ts: unknown): string {
  if (typeof ts !== "number" || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** Seconds since the first row of the same turn (`+2.4s`). */
function turnOffset(entry: TraceEntry): string {
  const first = sb.trace.find((e) => e.turn === entry.turn);
  const start = typeof first?.ts === "number" ? first.ts : entry.ts;
  if (typeof entry.ts !== "number" || typeof start !== "number") return "";
  return `+${formatDuration(entry.ts - start)}`;
}

/** Right-hand time cell; `title` carries the offset inside the turn. */
function appendStamp(row: HTMLElement, entry: TraceEntry): void {
  const text = clock(entry.ts);
  if (!text) return;
  const stamp = el("span", "ts", text);
  const offset = turnOffset(entry);
  if (offset) stamp.title = offset;
  row.appendChild(stamp);
}

/** Turn header carries the wall-clock start of that turn and event count. */
export function turnTitle(turn: number, ts?: unknown, count?: number): string {
  const label = t("web.sidebar.trace_turn", { n: turn });
  const time = clock(ts);
  let out = time ? `${label} · ${time}` : label;
  if (typeof count === "number" && count > 0) {
    const events = tracePlural("web.sidebar.trace_turn_count", count);
    if (events !== "web.sidebar.trace_turn_count") out += ` · ${events}`;
  }
  return out;
}

function rowArgs(entry: TraceEntry): string {
  if (entry.kind === "text" || entry.kind === "reasoning" || entry.kind === "phase") return "";
  // У `gate_timing` вся суть уже в подписи строки — разбивка живёт в детали.
  if (entry.kind === "gate") return "";
  if (entry.kind === "request") {
    const req = entry.request;
    if (!req || typeof req !== "object") return "";
    const data = req as Dict;
    const model = String(data.model || "");
    const count = Array.isArray(data.messages) ? data.messages.length : 0;
    const rendered = t("web.sidebar.trace_req_meta", { model, count });
    const base =
      rendered !== "web.sidebar.trace_req_meta" ? rendered : [model, count ? count + " msg" : ""].filter(Boolean).join(" · ");
    const purpose = typeof data.purpose === "string" && data.purpose ? " · " + data.purpose : "";
    return base + purpose;
  }
  if (entry.kind === "plan") {
    const idx = typeof entry.currentIndex === "number" ? entry.currentIndex : 0;
    const total = Array.isArray(entry.steps) ? entry.steps.length : 0;
    if (!total) return "";
    return t("web.rail.step_of", { cur: Math.min(idx + 1, total), total });
  }
  if (entry.kind === "question") return entry.text || "";
  if (entry.kind === "dlp") {
    const egress = entry.egress && typeof entry.egress === "object" ? (entry.egress as Dict) : {};
    const total = typeof egress.total === "number" ? egress.total : 0;
    return t("web.dlp.total", { count: total });
  }
  if (entry.kind === "error" && typeof entry.message === "string") {
    const line = entry.message.split("\n").map((l: string) => l.trim()).find((l: string) => l.length > 0) || "";
    return line.slice(0, 160);
  }
  // Диагностические строки несут смысл в одной строке (статус/лог/ретракт/
  // индекс/критик/компакция/проба/usage/аудит/claim/вывод).
  if (
    entry.text &&
    typeof entry.text === "string" &&
    entry.kind !== "tool" &&
    entry.kind !== "tool_fail"
  ) {
    const line =
      entry.text
        .split("\n")
        .map((l: string) => l.trim())
        .find((l: string) => l.length > 0) || "";
    return line.slice(0, 160);
  }
  return argText(entry.args);
}

export function renderRow(entry: TraceEntry): HTMLElement {
  const cls = ["trc", catClass(entry.kind, entry.name)];
  if (isWarn(entry)) cls.push("warn");
  if (sb.selected === entry.id) cls.push("sel");
  const row = el("div", cls.join(" "));
  row.dataset.id = String(entry.id);
  row.dataset.kind = String(entry.kind || "");
  if (typeof entry.turn === "number") row.dataset.turn = String(entry.turn);
  const g = el("span", "g");
  g.appendChild(icon(rowIcon(entry)));
  row.appendChild(g);
  row.appendChild(el("span", "lab", rowLabel(entry)));
  const args = rowArgs(entry);
  if (args) row.appendChild(el("span", "args", args));
  if (entry.durationMs) row.appendChild(el("span", "t", formatMs(entry.durationMs)));
  appendStamp(row, entry);
  // Строка — действие, доступное и с клавиатуры: тот же контракт, что клик.
  row.tabIndex = 0;
  row.setAttribute("role", "button");
  const activate = (): void => {
    // Снимок исходящего запроса (U20) — не деталь строки, а поп-ап: там
    // system/messages/tools целиком, в узкую панель они не влезают.
    if (entry.kind === "request") {
      openRequestDialog(entry.request);
      return;
    }
    if (entry.kind === "dlp") {
      openDlpDialog(entry.egress);
      return;
    }
    if (sb.selected === entry.id) {
      collapseDetail();
      return;
    }
    if (sb.listEl) sb.listEl.querySelectorAll(".trc.sel").forEach((n) => n.classList.remove("sel"));
    sb.selected = entry.id;
    row.classList.add("sel");
    renderDetail(entry);
  };
  row.addEventListener("click", activate);
  row.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    activate();
  });
  return row;
}

/** Repaint a streamed row in place (text/reasoning chunks share one shape). */
export function paintStreamRow(row: HTMLElement, entry: TraceEntry, _glyph: string): void {
  row.textContent = "";
  const g = el("span", "g");
  g.appendChild(icon(rowIcon(entry)));
  row.appendChild(g);
  row.appendChild(el("span", "lab", rowLabel(entry)));
  appendStamp(row, entry);
}

export function collapseDetail(): void {
  sb.selected = null;
  if (sb.detailEl) {
    sb.detailEl.hidden = true;
    sb.detailEl.parentElement?.classList.remove("trace-detail-open");
  }
  if (sb.listEl) sb.listEl.querySelectorAll(".trc.sel").forEach((n) => n.classList.remove("sel"));
}
