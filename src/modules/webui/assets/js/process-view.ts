// Попап фонового процесса: живой хвост вывода, статус и остановка.
// Оболочка — общий поддиалог (`subdialog.ts`): затемнение, Escape, клик по фону,
// focus trap и возврат фокуса приходят оттуда. Опрос — только пока попап открыт
// и процесс бежит: SSE для процессов не нужен, а после выхода таймер гаснет.
import { el } from "./dom.js";
import { t } from "./i18n.js";
import { api } from "./api.js";
import { formatDuration } from "./duration.js";
import { fmtDateTime } from "./format.js";
import { closeSubDialog, openSubDialog } from "./subdialog.js";

/** Хвост строк в ответе сервера (кап — `MAX_PROCESS_TAIL`). */
const TAIL = 300;
/** Период обновления, пока процесс бежит. */
const POLL_MS = 1000;
/** Порог «пользователь внизу»: автоскролл не выдёргивает из истории. */
const STICK_PX = 24;

export interface ProcessViewData {
  id: string;
  pid: number;
  command: string;
  cwd: string;
  /** Сессия-владелец: вывод и остановка идут через неё, а не через текущую сессию чата. */
  sessionId?: string;
  status: "running" | "exited" | "killed";
  exitCode: number | null;
  startedAt: string;
  endedAt?: string | null;
  durationMs?: number;
  running: boolean;
  log?: string;
  tail?: number;
}

interface OpenProcess {
  id: string;
  sessionId: string;
  wrap: HTMLElement;
  status: HTMLElement;
  meta: HTMLElement;
  command: HTMLElement;
  output: HTMLElement;
  kill: HTMLButtonElement;
  refresh: HTMLButtonElement;
  timer: number | null;
  killing: boolean;
}

/** Открытый попап; `null` — закрыт. Late-ответ сверяется по идентичности. */
let active: OpenProcess | null = null;

function statusText(p: ProcessViewData): string {
  if (p.status === "running") return t("web.process.status_running");
  if (p.status === "exited") return t("web.process.status_exited");
  return t("web.process.status_killed");
}

function statusClass(p: ProcessViewData): string {
  return p.status === "running" ? "run" : p.status === "exited" ? "ok" : "warn";
}

function metaText(p: ProcessViewData): string {
  const parts = ["pid " + p.pid];
  if (p.status === "running") {
    parts.push(p.id);
  } else {
    const code = p.exitCode === null ? "—" : String(p.exitCode);
    parts.push(t("web.process.exit_code", { code }));
  }
  const when = fmtDateTime(p.startedAt);
  if (when) parts.push(t("web.process.started_at", { time: when }));
  const duration = formatDuration(p.durationMs);
  if (duration) parts.push(t("web.process.duration", { duration }));
  return parts.join(" · ");
}

function stopTimer(ctx: OpenProcess): void {
  if (ctx.timer !== null) {
    window.clearInterval(ctx.timer);
    ctx.timer = null;
  }
}

function paint(ctx: OpenProcess, p: ProcessViewData): void {
  ctx.status.textContent = statusText(p);
  ctx.status.className = "proc-status " + statusClass(p);
  ctx.meta.textContent = metaText(p);
  ctx.meta.title = p.cwd;
  ctx.command.textContent = p.command;
  ctx.command.title = p.cwd;
  const stick = ctx.output.scrollTop + ctx.output.clientHeight >= ctx.output.scrollHeight - STICK_PX;
  const text = p.log && p.log.length ? p.log : t("web.process.empty");
  if (ctx.output.textContent !== text) ctx.output.textContent = text;
  if (stick) ctx.output.scrollTop = ctx.output.scrollHeight;
  ctx.kill.hidden = !p.running;
  ctx.kill.disabled = !p.running || ctx.killing;
  if (p.running) {
    ctx.kill.textContent = ctx.killing ? t("web.process.killing") : t("web.process.kill");
  }
}

function paintError(ctx: OpenProcess, message: string): void {
  ctx.status.textContent = t("web.process.unavailable");
  ctx.status.className = "proc-status warn";
  ctx.output.textContent = message;
  ctx.kill.hidden = true;
}

async function load(ctx: OpenProcess): Promise<void> {
  const r = await api<{ process?: ProcessViewData; error?: string }>(
    "/api/process?id=" +
      encodeURIComponent(ctx.id) +
      "&session=" +
      encodeURIComponent(ctx.sessionId) +
      "&tail=" +
      TAIL,
  );
  if (active !== ctx) return; // попап закрыли или открыли другой процесс
  if (!r.ok || !r.data || !r.data.process) {
    stopTimer(ctx);
    paintError(ctx, r.status === 404 ? t("web.process.gone") : t("web.process.unavailable"));
    return;
  }
  const p = r.data.process;
  paint(ctx, p);
  if (!p.running) stopTimer(ctx);
}

async function kill(ctx: OpenProcess): Promise<void> {
  if (ctx.killing || active !== ctx) return;
  ctx.killing = true;
  ctx.kill.disabled = true;
  ctx.kill.textContent = t("web.process.killing");
  const r = await api<{ process?: ProcessViewData }>("/api/process/kill", {
    method: "POST",
    body: { id: ctx.id, session: ctx.sessionId },
  });
  ctx.killing = false;
  if (active !== ctx) return;
  if (r.ok && r.data && r.data.process) {
    paint(ctx, r.data.process);
    stopTimer(ctx);
  } else {
    await load(ctx);
  }
}

/** Открыть (или заменить открытый) вывод процесса `id` текущей сессии. */
export function openProcessView(id: string, sessionId: string): void {
  if (!id || !sessionId) return;
  if (active) {
    stopTimer(active);
    active = null;
  }
  const status = el("span", "proc-status run", "");
  const meta = el("span", "proc-meta", "");
  const command = el("pre", "proc-cmd", "");
  const output = el("pre", "proc-out", t("web.process.loading"));
  const killBtn = el("button", "proc-kill", t("web.process.kill")) as HTMLButtonElement;
  killBtn.type = "button";
  const refresh = el("button", "proc-refresh", t("web.process.refresh")) as HTMLButtonElement;
  refresh.type = "button";
  refresh.title = t("web.process.refresh");
  refresh.setAttribute("aria-label", t("web.process.refresh"));

  const head = el("div", "proc-head");
  head.appendChild(status);
  head.appendChild(meta);
  const actions = el("span", "proc-actions");
  actions.appendChild(refresh);
  actions.appendChild(killBtn);
  head.appendChild(actions);

  const wrap = el("div", "process-view");
  wrap.appendChild(head);
  wrap.appendChild(command);
  wrap.appendChild(el("div", "proc-label", t("web.process.output")));
  wrap.appendChild(output);

  const ctx: OpenProcess = {
    id,
    sessionId,
    wrap,
    status,
    meta,
    command,
    output,
    kill: killBtn,
    refresh,
    timer: null,
    killing: false,
  };
  active = ctx;

  openSubDialog(t("web.process.title") + " · " + id, wrap, () => {
    if (active === ctx) active = null;
    stopTimer(ctx);
  });
  refresh.addEventListener("click", () => void load(ctx));
  killBtn.addEventListener("click", () => void kill(ctx));
  void load(ctx);
  ctx.timer = window.setInterval(() => void load(ctx), POLL_MS);
  setTimeout(() => {
    document.getElementById("closeSub")?.focus();
  }, 0);
}

/** Закрыть попап процесса, если он открыт. */
export function closeProcessView(): void {
  const overlay = document.getElementById("subOverlay");
  if (active && overlay && overlay.classList.contains("open")) closeSubDialog();
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && active) closeProcessView();
});
