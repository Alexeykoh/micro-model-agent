// Processes tab for `mma web`: background bash processes of the whole MMA
// instance (newest first). Internal scope tabs switch between "all sessions"
// and one session, so a process started in another chat stays reachable.
// A row opens the live output popup bound to the process' own session.
import { api } from "../api.js";
import { el, icon } from "../dom.js";
import { formatDuration } from "../duration.js";
import { fmtDateTime } from "../format.js";
import { t } from "../i18n.js";
import { openProcessView, type ProcessViewData } from "../process-view.js";
import { mqNarrow, sb } from "./state.js";
import { setSidebarDrawer } from "./drawer.js";

/** Поллинг идёт и при скрытой вкладке: он питает индикатор на её иконке. */
const POLL_MS = 3000;
/** Псевдо-сессия «все»: processes of every session, newest first. */
const ALL = "*";

let procs: ProcessViewData[] = [];
let scope = ALL;
let loaded = false;
let loading = false;
let unavailable = false;
let timer: number | null = null;

function bodyEl(): HTMLElement | null {
  return document.getElementById("processesBody");
}

function sessionId(): string {
  return (sb.el && sb.el.dataset.sid) || "";
}

function ensurePoll(): void {
  if (timer !== null) return;
  timer = window.setInterval(() => void load(), POLL_MS);
}

// Страница закрывается: гасим фоновый поллинг, чтобы не держать таймер.
window.addEventListener("beforeunload", () => {
  if (timer === null) return;
  window.clearInterval(timer);
  timer = null;
});

/** Точка на вкладке: видна, пока где-либо в инстансе бежит процесс. */
function paintIndicator(): void {
  const tab = document.querySelector<HTMLElement>('.sb-tab[data-tab="processes"]');
  if (!tab) return;
  tab.dataset.indicator = procs.some((p) => p.running) ? "live" : "";
}

function startedMs(p: ProcessViewData): number {
  const ms = Date.parse(p.startedAt);
  return Number.isFinite(ms) ? ms : 0;
}

function statusText(p: ProcessViewData): string {
  if (p.status === "running") return t("web.process.status_running");
  if (p.status === "exited") return t("web.process.status_exited");
  return t("web.process.status_killed");
}

function glyphOf(p: ProcessViewData): [string, string] {
  if (p.status === "running") return ["loader-circle", "run"];
  if (p.status === "exited") {
    return [p.exitCode === 0 ? "circle-check" : "circle-x", p.exitCode === 0 ? "ok" : "warn"];
  }
  return ["circle-stop", "dim"];
}

/** Подпись глифа: не только цвет, но и что именно случилось (и код выхода). */
function glyphTitle(p: ProcessViewData): string {
  if (p.status === "running") return t("web.process.status_running");
  if (p.status === "exited") {
    const base = t("web.process.status_exited");
    return p.exitCode == null ? base : `${base} · ${t("web.process.exit_code", { code: p.exitCode })}`;
  }
  return t("web.process.status_killed");
}

function shortSid(sid: string): string {
  return sid.length > 12 ? sid.slice(0, 12) + "…" : sid;
}

/** Сессии с процессами, свежие сверху. */
function sessionsOf(): string[] {
  const seen = new Set<string>();
  for (const p of procs) if (p.sessionId) seen.add(p.sessionId);
  const last = (sid: string): number =>
    procs.reduce((max, p) => (p.sessionId === sid ? Math.max(max, startedMs(p)) : max), 0);
  return [...seen].sort((a, b) => last(b) - last(a));
}

function visible(): ProcessViewData[] {
  if (scope === ALL) return procs;
  return procs.filter((p) => p.sessionId === scope);
}

function openRow(p: ProcessViewData): void {
  openProcessView(p.id, p.sessionId || sessionId());
  if (mqNarrow()) setSidebarDrawer(false);
}

function scopeTab(label: string, value: string, live: boolean, count: number): HTMLElement {
  const btn = el("button", "proc-scope" + (scope === value ? " on" : "")) as HTMLButtonElement;
  btn.type = "button";
  btn.setAttribute("aria-pressed", String(scope === value));
  btn.dataset.scope = value;
  btn.appendChild(el("span", "proc-scope-label", label));
  if (count) btn.appendChild(el("span", "proc-scope-n", String(count)));
  if (live) {
    const dot = el("span", "proc-scope-live");
    dot.title = t("web.processes.live");
    btn.appendChild(dot);
  }
  btn.addEventListener("click", () => {
    scope = value;
    renderProcesses();
  });
  return btn;
}

/** Внутренние табы: «Все» + по табу на сессию, у которой есть процессы. */
function renderScopes(host: HTMLElement): void {
  const sessions = sessionsOf();
  if (sessions.length === 0) return;
  if (scope !== ALL && !sessions.includes(scope)) scope = ALL;
  const bar = el("div", "proc-scopes");
  bar.setAttribute("role", "tablist");
  bar.setAttribute("aria-label", t("web.processes.scope_aria"));
  bar.appendChild(scopeTab(t("web.processes.scope_all"), ALL, procs.some((p) => p.running), procs.length));
  for (const sid of sessions) {
    const group = procs.filter((p) => p.sessionId === sid);
    bar.appendChild(scopeTab(shortSid(sid), sid, group.some((p) => p.running), group.length));
  }
  host.appendChild(bar);
}

function processRow(p: ProcessViewData): HTMLElement {
  const row = el("div", "sbrun" + (p.running ? " live" : ""));
  const [glyph, cls] = glyphOf(p);
  const glyphEl = el("span", "sbrun-g " + cls);
  glyphEl.appendChild(icon(glyph));
  const glyphLabel = glyphTitle(p);
  glyphEl.title = glyphLabel;
  glyphEl.setAttribute("aria-label", glyphLabel);
  row.appendChild(glyphEl);
  const main = el("span", "sbrun-main");
  main.appendChild(el("span", "sbrun-task", p.command || p.id));
  const meta = ["pid " + p.pid, statusText(p)];
  if (scope === ALL && p.sessionId) {
    meta.push(t("web.processes.session", { id: shortSid(p.sessionId) }));
  }
  main.appendChild(el("span", "sbrun-meta", meta.join(" · ")));
  const timing = [fmtDateTime(p.startedAt), formatDuration(p.durationMs)].filter(Boolean).join(" · ");
  if (timing) main.appendChild(el("span", "sbrun-meta sbrun-time", timing));
  row.appendChild(main);
  row.tabIndex = 0;
  row.title = t("web.process.open_title") + " · " + p.id;
  row.addEventListener("click", () => openRow(p));
  row.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    openRow(p);
  });
  return row;
}

/** Полный пересбор вкладки. */
export function renderProcesses(): void {
  const host = bodyEl();
  if (!host) return;
  host.textContent = "";
  if (unavailable) {
    host.appendChild(el("div", "fdim", t("web.processes.unavailable")));
    return;
  }
  if (!loaded) {
    host.appendChild(el("div", "fdim", t("web.processes.loading")));
    return;
  }
  renderScopes(host);
  const rows = visible();
  if (rows.length === 0) {
    host.appendChild(el("div", "fdim", t("web.processes.empty")));
    return;
  }
  for (const p of rows) host.appendChild(processRow(p));
}

async function load(): Promise<void> {
  if (loading) return;
  loading = true;
  try {
    const r = await api<{ processes?: ProcessViewData[] }>("/api/processes/all");
    if (!r.ok || !r.data || !Array.isArray(r.data.processes)) {
      unavailable = true;
      procs = [];
    } else {
      unavailable = false;
      // Порядок «сначала новые» держим и здесь: не полагаемся на порядок провода.
      procs = [...r.data.processes].sort((a, b) => startedMs(b) - startedMs(a));
    }
    loaded = true;
  } catch {
    unavailable = true;
    procs = [];
    loaded = true;
  } finally {
    loading = false;
    paintIndicator();
    if (sb.active === "processes") renderProcesses();
  }
}

/** Сессия чата сменилась: перечитываем общий список, выбранный таб сохраняем. */
export function sidebarProcessesSessionChanged(): void {
  loaded = false;
  unavailable = false;
  procs = [];
  paintIndicator();
  ensurePoll();
  void load();
  if (sb.active === "processes") sidebarProcessesState();
}

/** Дёргается при активации вкладки и смене сессии. */
export function sidebarProcessesState(): void {
  if (sb.active !== "processes") return; // фоновый поллинг индикатора живёт сам
  if (!loaded && !loading) void load();
  else renderProcesses();
  ensurePoll();
}
