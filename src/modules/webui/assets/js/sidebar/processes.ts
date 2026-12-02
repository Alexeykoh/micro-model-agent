// Processes tab for `mma web`: background bash processes of the active session
// (newest first). The list comes from the in-memory `GET /api/processes` store;
// a row opens the live output popup (`process-view.ts`). While the tab is
// active it refreshes on a small interval so a process started by the agent
// appears without a manual reload; leaving the tab stops the timer.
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

let procs: ProcessViewData[] = [];
let loaded = false;
let loading = false;
let unavailable = false;
let loadedFor = "";
let timer: number | null = null;

function bodyEl(): HTMLElement | null {
  return document.getElementById("processesBody");
}

function sessionId(): string {
  return (sb.el && sb.el.dataset.sid) || "";
}

function stopPoll(): void {
  if (timer !== null) {
    window.clearInterval(timer);
    timer = null;
  }
}

function ensurePoll(): void {
  if (timer !== null) return;
  timer = window.setInterval(() => {
    if (!sessionId()) {
      stopPoll();
      return;
    }
    void load();
  }, POLL_MS);
}

/** Точка на вкладке: видна, пока в сессии есть хоть один бегущий процесс. */
function paintIndicator(): void {
  const tab = document.querySelector<HTMLElement>('.sb-tab[data-tab="processes"]');
  if (!tab) return;
  const running = procs.some((p) => p.running);
  tab.dataset.indicator = running ? "live" : "";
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

function openRow(p: ProcessViewData): void {
  openProcessView(p.id, sessionId());
  if (mqNarrow()) setSidebarDrawer(false);
}

function processRow(p: ProcessViewData): HTMLElement {
  const row = el("div", "sbrun");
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
  if (procs.length === 0) {
    host.appendChild(el("div", "fdim", t("web.processes.empty")));
    return;
  }
  for (const p of procs) host.appendChild(processRow(p));
}

async function load(): Promise<void> {
  const sid = sessionId();
  if (!sid) {
    procs = [];
    loaded = true;
    paintIndicator();
    if (sb.active === "processes") renderProcesses();
    return;
  }
  if (loading) return;
  loading = true;
  try {
    const r = await api<{ processes?: ProcessViewData[] }>(
      "/api/processes?session=" + encodeURIComponent(sid),
    );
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

/** Сессия вкладки сменилась: список прошлой сессии больше не показываем. */
export function sidebarProcessesSessionChanged(): void {
  loadedFor = "";
  loaded = false;
  unavailable = false;
  procs = [];
  paintIndicator();
  if (sessionId()) {
    ensurePoll();
    void load();
  } else {
    stopPoll();
  }
  if (sb.active === "processes") sidebarProcessesState();
}

/** Дёргается при активации вкладки и смене сессии. */
export function sidebarProcessesState(): void {
  if (sb.active !== "processes") return; // фоновый поллинг индикатора живёт сам
  const sid = sessionId();
  if (loadedFor !== sid) {
    loadedFor = sid;
    loaded = false;
    unavailable = false;
    procs = [];
  }
  if (!loaded && !loading) void load();
  else renderProcesses();
  ensurePoll();
}
