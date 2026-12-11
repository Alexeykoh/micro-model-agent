// Процессы фоновых bash-команд для `mma web`: список, живой хвост вывода и
// остановка. Источник — тот же in-memory реестр, что у тулов `process_*`
// (`src/modules/processes`), поэтому веб показывает ровно то, чем управляет
// модель. Процессы другой сессии не видны: `session` обязателен и сверяется.
//
// Ответы — данные, без готовых подписей: статус/тексты локализует клиент.
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve, sep } from "node:path";
import { processRegistry, type ManagedProcess } from "../../processes";
import { readJsonBody } from "../http/body";
import { sendJson } from "../util";

/** Потолок хвоста вывода (строк) — как у `process_log`, чтобы не лить мегабайты. */
export const MAX_PROCESS_TAIL = 300;
/** Хвост по умолчанию для попапа процесса. */
export const DEFAULT_PROCESS_TAIL = 200;

/** Wire-форма процесса: метаданные + опционально хвост лога. */
export interface ProcessView {
  id: string;
  pid: number;
  command: string;
  cwd: string;
  /** Сессия-владелец; отсутствует у процессов, запущенных без сессии. */
  sessionId?: string;
  status: ManagedProcess["status"];
  exitCode: number | null;
  startedAt: string;
  endedAt: string | null;
  /** Сколько процесс уже работал (бегущий) или проработал всего (завершённый). */
  durationMs: number;
  running: boolean;
  log?: string;
  tail?: number;
}

/** Длительность в мс: до `endedAt` у завершённого, до «сейчас» у бегущего. */
function durationOf(entry: ManagedProcess): number {
  const started = Date.parse(entry.startedAt);
  if (!Number.isFinite(started)) return 0;
  const ended = entry.endedAt ? Date.parse(entry.endedAt) : Date.now();
  if (!Number.isFinite(ended)) return 0;
  return Math.max(0, ended - started);
}

function viewOf(entry: ManagedProcess, tail?: number): ProcessView {
  const out: ProcessView = {
    id: entry.id,
    pid: entry.pid,
    command: entry.command,
    cwd: entry.cwd,
    sessionId: entry.sessionId,
    status: entry.status,
    exitCode: entry.exitCode,
    startedAt: entry.startedAt,
    endedAt: entry.endedAt ?? null,
    durationMs: durationOf(entry),
    running: entry.status === "running",
  };
  if (tail !== undefined) {
    out.log = processRegistry.getLog(entry.id, tail);
    out.tail = tail;
  }
  return out;
}

function sessionOf(reqUrl: URL): string {
  return reqUrl.searchParams.get("session") || "";
}

function clampTail(raw: string | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return DEFAULT_PROCESS_TAIL;
  return Math.min(MAX_PROCESS_TAIL, Math.max(1, Math.floor(n)));
}

function killOr404(
  res: ServerResponse,
  id: string,
  session: string,
): void {
  if (!id) {
    sendJson(res, 400, { error: "id_required" });
    return;
  }
  const entry = processRegistry.get(id, session);
  if (!entry) {
    sendJson(res, 404, { error: "process_not_found" });
    return;
  }
  processRegistry.kill(id);
  // `kill` синхронно меняет статус на `killed`; повторное чтение даёт актуальный вид.
  const after = processRegistry.get(id, session) ?? entry;
  sendJson(res, 200, { ok: true, process: viewOf(after) });
}

/** Свежие сверху; сравнение числовое, чтобы порядок не зависел от локали. */
function listViews(sessionId?: string): ProcessView[] {
  return processRegistry
    .list(sessionId)
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
    .map((entry) => viewOf(entry));
}

/** `GET /api/processes?session=<id>` — процессы сессии (свежие сверху). */
export function handleProcessList(req: IncomingMessage, res: ServerResponse, reqUrl: URL): void {
  if (req.method !== "GET") return;
  const session = sessionOf(reqUrl);
  if (!session) {
    sendJson(res, 400, { error: "session_required" });
    return;
  }
  sendJson(res, 200, { processes: listViews(session) });
}

/** Нормализация пути для сравнения (Windows — без регистра). */
function normPath(path: string): string {
  const abs = resolve(path);
  return process.platform === "win32" ? abs.toLowerCase() : abs;
}

/** `cwd` лежит внутри workspace (или совпадает с ним). */
function inWorkspace(cwd: string, workspace: string): boolean {
  const root = normPath(workspace);
  const target = normPath(cwd);
  return target === root || target.startsWith(root.endsWith(sep) ? root : `${root}${sep}`);
}

/**
 * `GET /api/processes/all?session=<id>` — процессы в скоупе проекта/сессии.
 *
 * Без `session` возвращаются только процессы, чей `cwd` лежит внутри
 * workspace: глобальный список больше не раскрывает команды чужих проектов.
 * С `session` — только процессы этой сессии.
 */
export function handleProcessListAll(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  workspace?: string,
): void {
  if (req.method !== "GET") return;
  const session = sessionOf(reqUrl);
  if (session) {
    sendJson(res, 200, { processes: listViews(session) });
    return;
  }
  const scoped = workspace
    ? processRegistry
        .list()
        .filter((entry) => inWorkspace(entry.cwd, workspace))
        .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))
        .map((entry) => viewOf(entry))
    : [];
  sendJson(res, 200, { processes: scoped });
}

/** `GET /api/process?id=<proc>&session=<id>&tail=<n>` — один процесс + вывод. */
export function handleProcessGet(req: IncomingMessage, res: ServerResponse, reqUrl: URL): void {
  if (req.method !== "GET") return;
  const session = sessionOf(reqUrl);
  if (!session) {
    sendJson(res, 400, { error: "session_required" });
    return;
  }
  const id = reqUrl.searchParams.get("id") || "";
  if (!id) {
    sendJson(res, 400, { error: "id_required" });
    return;
  }
  const entry = processRegistry.get(id, session);
  if (!entry) {
    sendJson(res, 404, { error: "process_not_found" });
    return;
  }
  const tail = clampTail(reqUrl.searchParams.get("tail"));
  sendJson(res, 200, { process: viewOf(entry, tail) });
}

/**
 * `POST /api/process/kill` `{ id, session }` — остановить дерево процесса.
 * Тело читается асинхронно; роут отвечает сам, `handleApi` не ждёт.
 */
export async function handleProcessKill(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  maxBodyBytes: number,
): Promise<void> {
  if (req.method !== "POST") return;
  let body: Record<string, unknown>;
  try {
    body = (await readJsonBody(req, maxBodyBytes)) ?? {};
  } catch {
    sendJson(res, 400, { error: "bad_request" });
    return;
  }
  const id = typeof body.id === "string" ? body.id : "";
  const session = typeof body.session === "string" && body.session ? body.session : sessionOf(reqUrl);
  if (!session) {
    sendJson(res, 400, { error: "session_required" });
    return;
  }
  killOr404(res, id, session);
}

/** Узкий срез состояния, нужный группе (кап тела POST, workspace). */
export interface ProcessApiState {
  maxBodyBytes: number;
  /** Корень workspace: без сессии `/all` ограничен им. */
  workspace?: string;
}

/**
 * Префикс-группа `/api/process*`: сама разбирает путь и сообщает, обработала
 * ли запрос (`handleApi` идёт по карте групп без цепочек `if`).
 */
export function handleProcessesApi(
  req: IncomingMessage,
  res: ServerResponse,
  reqUrl: URL,
  s: ProcessApiState,
): boolean {
  if (reqUrl.pathname === "/api/processes/all" && req.method === "GET") {
    handleProcessListAll(req, res, reqUrl, s.workspace);
    return true;
  }
  if (reqUrl.pathname === "/api/processes" && req.method === "GET") {
    handleProcessList(req, res, reqUrl);
    return true;
  }
  if (reqUrl.pathname === "/api/process" && req.method === "GET") {
    handleProcessGet(req, res, reqUrl);
    return true;
  }
  if (reqUrl.pathname === "/api/process/kill" && req.method === "POST") {
    void handleProcessKill(req, res, reqUrl, s.maxBodyBytes);
    return true;
  }
  return false;
}
