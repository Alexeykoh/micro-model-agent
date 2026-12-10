// Pure formatting helpers + tool taxonomy for the `mma web` frontend.

import { t } from "./i18n.js";
import { settings } from "./store.js";
import { formatDuration } from "./duration.js";

export const CATEGORIES: Record<string, string[]> = {
  recon: [
    "read_file",
    "document_read",
    "list_dir",
    "glob",
    "grep",
    "file_info",
    "project_map",
    "chunk_query",
    "web_search",
    "web_fetch",
    "history",
    "recall",
    "process_list",
    "process_log",
  ],
  mutate: ["write_file", "edit_file", "create_dir", "delete_file", "move_file", "attach_image"],
  execute: [
    "bash",
    "process_kill",
    "pipeline_run",
    "browser",
    "download_file",
    "subagent",
    "mcp_call",
  ],
  meta: [
    "plan",
    "plan_step",
    "todo",
    "verify",
    "lsp_check",
    "enable_tools",
    "set_thinking",
    "load_skill",
    "unload_skill",
    "remember",
  ],
};

export const FILE_TOOLS = [
  "read_file",
  "document_read",
  "write_file",
  "edit_file",
  "list_dir",
  "delete_file",
  "move_file",
  "file_info",
];
// Tools whose `path` argument points at a readable file the viewer can open.
// `list_dir` is a directory, `delete_file`/`move_file` leave the file gone.
export const OPENABLE_TOOLS = ["read_file", "write_file", "edit_file", "file_info"];
export const LINK_TOOLS = ["web_fetch", "download_file"];

export function categoryOf(name: string): string {
  for (const cat of Object.keys(CATEGORIES)) {
    if (CATEGORIES[cat].indexOf(name) !== -1) return cat;
  }
  return "meta";
}

// Registry names of plugin tools are `plugin__<plugin>__<tool>`; the fallback
// humanizer would repeat the plugin when the tool name already starts with it
// («Plugin weather weather forecast»). Show the plugin name once.
const PLUGIN_TOOL = /^plugin__(.+?)__(.+)$/;

function humanizeToken(value: string): string {
  return value.replace(/[_-]+/g, " ").trim();
}

function pluginToolLabel(name: string): string | null {
  const m = PLUGIN_TOOL.exec(name);
  if (!m) return null;
  const plugin = humanizeToken(m[1]);
  const tool = humanizeToken(m[2]);
  const body = tool.toLowerCase().startsWith(plugin.toLowerCase()) ? tool : `${plugin} · ${tool}`;
  const key = "tool.plugin_label";
  const rendered = t(key, { name: body });
  return rendered === key ? null : rendered;
}

// Friendly, localized tool label from `tool.friendly.*`; humanize unknown names.
export function labelOf(name: string): string {
  const key = "tool.friendly." + name;
  const s = t(key);
  if (s !== key) return s;
  const plugin = pluginToolLabel(name);
  if (plugin) return plugin;
  const human = String(name).replace(/_/g, " ");
  return human.charAt(0).toUpperCase() + human.slice(1);
}

// DLP-псевдонимы вида `<PATH:abc>` приходят только внешнему API-клиенту.
// `DP` — фолбэк-метка неизвестного класса из data-policy/tokens.ts.
const HIDDEN_LABEL = "PATH|HOST|ENV|PII|SECRET|FILE|DP";
const HIDDEN_TOKEN = new RegExp(`<\\s*(?:${HIDDEN_LABEL})\\s*:[^>]*>`, "i");
const HIDDEN_TOKEN_G = new RegExp(`<\\s*(${HIDDEN_LABEL})\\s*:[^>]*>`, "gi");

/** True, если строка содержит DLP-псевдоним (внешний клиент). */
export function isHiddenText(text: unknown): boolean {
  return typeof text === "string" && HIDDEN_TOKEN.test(text);
}

/**
 * Заменяет псевдоним короткой меткой класса (`‹PII›`), сохраняя окружающий
 * контекст. Длинная фраза «скрыто политикой данных» в середине identifier'а
 * (`proc_<PII:…>10_45`) делала строку нечитаемой; объяснение живёт в тултипе
 * DLP-бейджа и в `web.egress.hidden_tip`.
 */
export function hiddenText(text: string): string {
  return text.replace(HIDDEN_TOKEN_G, (_all: string, label: string) =>
    t("web.egress.hidden_short", { kind: label.toUpperCase() }),
  );
}

/**
 * Сводка аргументов `jev_decide`: состояние (обрезанное) + число вопросов.
 * Сырой JSON вопросов в строке шага не читается и шумит.
 */
export function jevArgText(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const rec = args as Record<string, unknown>;
  const state = typeof rec.state === "string" ? rec.state : "";
  const questions = rec.questions;
  const count =
    questions && typeof questions === "object" && !Array.isArray(questions)
      ? Object.keys(questions as Record<string, unknown>).length
      : 0;
  const short = state.length > 70 ? state.slice(0, 67) + "…" : state;
  return t("ui.jev_summary", { state: hiddenText(short), count: String(count) });
}

export function argText(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const rec = args as Record<string, unknown>;
  const keys = [
    "path",
    "file",
    "dir",
    "command",
    "query",
    "url",
    "pattern",
    "name",
    "id",
    "text",
    "prompt",
    "task",
  ];
  for (const key of keys) {
    if (typeof rec[key] === "string" && rec[key]) return hiddenText(rec[key] as string);
  }
  const keys2 = Object.keys(rec);
  if (!keys2.length) return "";
  const val = rec[keys2[0]];
  if (typeof val === "string") return hiddenText(val);
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  try {
    const json = JSON.stringify(args);
    return json === "{}" ? "" : hiddenText(json.slice(0, 120));
  } catch {
    return "";
  }
}

/**
 * Human slice of a `document_read` call: "blocks 10–25" / "section B".
 * `all` (or a missing selector) reads everything — no slice to show.
 */
function documentRangeText(selector: unknown): string {
  if (typeof selector !== "string") return "";
  const s = selector.trim();
  const blocks = /^blocks:(\d+)-(\d+)$/i.exec(s);
  if (blocks) return t("documents.read_blocks", { from: blocks[1], to: blocks[2] });
  const section = /^section:(.+)$/i.exec(s);
  if (section) return t("documents.read_section", { title: section[1].trim() });
  return "";
}

/**
 * Human range of a read call: `read_file` → "926–995" / "from line 926" /
 * "1–70"; `document_read` → "blocks 10–25" / "section B". Two identical file
 * rows are then distinguishable (same file, different slice).
 */
export function readRangeText(name: string, args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const rec = args as Record<string, unknown>;
  if (name === "document_read") return documentRangeText(rec.selector);
  if (name !== "read_file") return "";
  const offset = Number(rec.offset);
  const limit = Number(rec.limit);
  const hasOffset = Number.isFinite(offset) && offset > 0;
  const hasLimit = Number.isFinite(limit) && limit > 0;
  if (hasOffset && hasLimit) return t("web.tool.lines", { from: offset, to: offset + limit - 1 });
  if (hasOffset) return t("web.tool.lines_from", { from: offset });
  if (hasLimit) return t("web.tool.lines", { from: 1, to: limit });
  return "";
}

/** Обратная совместимость: все старые вызовы теперь идут через единый формат. */
export function formatMs(ms: number | null | undefined): string {
  return formatDuration(ms);
}

// Effective chat verbosity, mirroring `resolveVerbosity` in src/ui/theme.ts:
// explicit `ui.verbosity` wins; the legacy boolean maps to verbose/quiet. A
// fresh config defaults to `quiet`, so the web feed matches the terminal.
export function verbosity(): string {
  const ui = (settings.config && settings.config.ui) || {};
  if (ui.verbosity) return ui.verbosity;
  return ui.verbose ? "verbose" : "quiet";
}

/** Step folding in the feed (option `ui.collapseSteps`, default on). Verbose
 *  always keeps the full detail, regardless of the toggle. */
export function collapseSteps(): boolean {
  const ui = (settings.config && settings.config.ui) || {};
  return ui.collapseSteps !== false && verbosity() !== "verbose";
}

// First non-empty line of a tool result — the calm one-line cause shown in
// quiet mode instead of the whole model-facing body.
export function firstOutputLine(text: string | null | undefined): string {
  if (typeof text !== "string" || !text) return "";
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (line) return line.length > 200 ? line.slice(0, 197) + "…" : line;
  }
  return "";
}

// Case-insensitive substring match for dropdown filters (model / session
// search). Empty query matches everything; non-strings stringify safely.
export function matchesQuery(haystack: unknown, q: unknown): boolean {
  const needle = String(q == null ? "" : q)
    .trim()
    .toLowerCase();
  if (!needle) return true;
  return (
    String(haystack == null ? "" : haystack)
      .toLowerCase()
      .indexOf(needle) !== -1
  );
}

/** Абсолютное время события: `03.12 14:22` (год — только для другого года). */
export function fmtDateTime(ts: string | number | null | undefined): string {
  if (!ts) return "";
  const d = new Date(ts);
  if (!isFinite(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  const year = d.getFullYear() === new Date().getFullYear() ? "" : "." + d.getFullYear();
  return (
    pad(d.getDate()) + "." + pad(d.getMonth() + 1) + year + " " + pad(d.getHours()) + ":" + pad(d.getMinutes())
  );
}

export function relTime(ts: string | number | null | undefined): string {
  if (!ts) return "";
  const diff = Date.now() - new Date(ts).getTime();
  if (!isFinite(diff) || diff < 0) return "";
  const min = Math.floor(diff / 60000);
  if (min < 1) return "now";
  if (min < 60) return min + "m";
  const hrs = Math.floor(min / 60);
  if (hrs < 24) return hrs + "h";
  const days = Math.floor(hrs / 24);
  return days + "d";
}

export function fmtTokens(n: number): string {
  // Пороги — с округлением: 999 999 → «1.0M», а не «1000.0K».
  if (n >= 999_950_000) return (n / 1_000_000_000).toFixed(1) + "B";
  if (n >= 999_950) return (n / 1_000_000).toFixed(1) + "M";
  return n >= 1000 ? (n / 1000).toFixed(1) + "K" : String(n);
}
// Human byte size for download progress (`3.1 MB`).
export function fmtBytes(n: number): string {
  if (!isFinite(n) || n < 0) return "";
  if (n < 1024) return n + " B";
  if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
  return (n / (1024 * 1024)).toFixed(1) + " MB";
}
// Compact context-window label for selectors and the model panel.
export function contextLabel(): string {
  const n = (settings.config && settings.config.contextWindow) || 0;
  return n ? Math.round(n / 1024) + "K" : "—";
}
