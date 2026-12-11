// Параметризованные `/api/sessions/:id/<sub>` GET-роуты и `DELETE /:id`
// (вынесено из `sessions-api.ts`, правило ≤300). DELETE прокинут колбэком,
// чтобы не заводить цикл импортов с `sessions-api`.
//
// `safeDecode` превращает битый `%`-escape в 400 (иначе `URIError` ронял
// процесс). `owned` — единый гард владения: нет менеджера → 503, нет меты или
// сессия чужого проекта → 404 (не раскрываем существование).
import type { IncomingMessage, ServerResponse } from "node:http";
import { safeDecode } from "../../../runtime/decode";
import { isSafeSessionIdPath } from "../../session/id";
import { sendJson } from "../util";
import { inWorkspace } from "./project-scope";
import { handleSessionHistory } from "./history-api";
import { handleSessionImage } from "./images-api";
import { handleSessionLog } from "./log-api";
import { handleSubagentRunsGet, handleSubagentInterrupt } from "./subagent-api";
import { handleSessionSecurity } from "./security-api";
import { handleSystemPromptGet } from "./system-prompt-api";
import type {
  SessionStore,
  RuntimeState,
  HttpTransport,
  SseTransport,
  WorkspaceStore,
} from "../state";

/** Сессия текущего workspace или `null` (ответ уже отправлен). */
type ItemState = SessionStore &
  RuntimeState &
  HttpTransport &
  SseTransport &
  Pick<WorkspaceStore, "workspace">;

/** Декодирует id и проверяет владение; ответ 400/503/404 уже отправлен. */
function ownedId(raw: string, res: ServerResponse, s: ItemState): string | null {
  const manager = s.sessionManager;
  if (!manager) {
    sendJson(res, 503, { error: "sessions_unavailable" });
    return null;
  }
  const id = safeDecode(raw);
  if (id === null) {
    sendJson(res, 400, { error: "bad request" });
    return null;
  }
  // Traversal/абсолютный путь — 400, а не 404: это ошибка формы, не «нет сессии».
  if (id && !isSafeSessionIdPath(id)) {
    sendJson(res, 400, { error: "bad request" });
    return null;
  }
  const meta = manager.get(id);
  if (!id || !meta || !inWorkspace(meta, s.workspace)) {
    sendJson(res, 404, { error: "not_found" });
    return null;
  }
  return id;
}

/** Битый `%`-escape в хвосте пути → 400 (ответ отправлен). */
function decodedName(raw: string, res: ServerResponse): string | null {
  const value = safeDecode(raw);
  if (value === null) {
    sendJson(res, 400, { error: "bad request" });
    return null;
  }
  return value;
}

export function handleSessionItem(
  req: IncomingMessage,
  res: ServerResponse,
  p: string,
  s: ItemState,
  onDelete: (id: string) => void,
): boolean {
  if (!p.startsWith("/api/sessions/")) return false;
  const tail = p.slice("/api/sessions/".length);
  if (req.method === "DELETE") {
    const id = ownedId(tail, res, s);
    if (id) onDelete(id);
    return true;
  }
  if (req.method === "POST") {
    // POST /api/sessions/:id/subagents/:runId/interrupt
    if (!tail.endsWith("/interrupt") || !tail.includes("/subagents/")) return false;
    const rest = tail.slice(0, -"/interrupt".length);
    const cut = rest.indexOf("/subagents/");
    if (cut <= 0) return false;
    const id = ownedId(rest.slice(0, cut), res, s);
    if (!id) return true;
    const runId = decodedName(rest.slice(cut + "/subagents/".length), res);
    if (runId === null) return true;
    handleSubagentInterrupt(res, id, runId, s);
    return true;
  }
  if (req.method !== "GET") return false;
  if (tail.endsWith("/history")) {
    const id = ownedId(tail.slice(0, -"/history".length), res, s);
    if (id) handleSessionHistory(res, id, s);
    return true;
  }
  if (tail.endsWith("/log")) {
    const id = ownedId(tail.slice(0, -"/log".length), res, s);
    if (id) handleSessionLog(req, res, id, s);
    return true;
  }
  if (tail.endsWith("/subagents")) {
    const id = ownedId(tail.slice(0, -"/subagents".length), res, s);
    if (id) handleSubagentRunsGet(req, res, id, s);
    return true;
  }
  if (tail.endsWith("/system-prompt")) {
    const id = ownedId(tail.slice(0, -"/system-prompt".length), res, s);
    if (id) handleSystemPromptGet(res, id, s.pool);
    return true;
  }
  if (tail.endsWith("/security")) {
    // U22: журнал защиты (бэкфилл из audit.jsonl сессии + живой буфер).
    const id = ownedId(tail.slice(0, -"/security".length), res, s);
    if (id) {
      const query = new URL(req.url ?? "", "http://localhost").searchParams;
      handleSessionSecurity(
        res,
        id,
        query.get("limit"),
        s.sessionManager?.getSessionDirectory?.(id),
      );
    }
    return true;
  }
  if (tail.includes("/images/")) {
    const cut = tail.indexOf("/images/");
    const id = ownedId(tail.slice(0, cut), res, s);
    if (!id) return true;
    const name = decodedName(tail.slice(cut + "/images/".length), res);
    if (name === null) return true;
    handleSessionImage(res, id, name, s);
    return true;
  }
  return false;
}
