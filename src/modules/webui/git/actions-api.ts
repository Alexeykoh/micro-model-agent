// REST вкладки Changes: `POST /api/git/approve` и `POST /api/git/action`.
//
// Двухшаговый approval (спека `2026-12-01-web-git-actions-design` §2–3):
// approve только минтит одноразовое разрешение, action — потребляет его и
// исполняет ровно одобренный запрос. Пишущего shell-пути нет: argv строит
// `actions-core`, исполняет `runGit`.
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve } from "node:path";
import type { AppConfig } from "../../../config/types";
import { hiddenReason } from "../../security/data-policy/path-policy";
import { matchProtectedPath } from "../../security/protected-paths";
import { escapes } from "../../../runtime/workspace-fs";
import { invalidateGitCache, type GitCacheState } from "./snapshot-cache";
import { apiHiddenGlobs } from "../file/hidden";
import { broadcast, type SseTransport } from "../state-sse";
import { readJsonBody } from "../http/body";
import { requestError, sendJson } from "../util";
import {
  applyGitAction,
  GIT_APPROVALS_MAX,
  newGitApproval,
  parseGitActionRequest,
  planGitAction,
  readChanges,
  gitActionFingerprint,
  stagedSignature,
  type GitActionFailure,
  type GitActionRequest,
  type GitApproval,
} from "./actions-core";

/** Узкий вход git-действий: workspace, живые разрешения, busy-флаги. */
export interface GitActionsStore {
  workspace?: string;
  config?: AppConfig;
  busy: boolean;
  maxBodyBytes: number;
  gitApprovals: Map<string, GitApproval>;
  gitActionInFlight: boolean;
  gitCache?: GitCacheState;
  /** Пул ходов: busy-флаг состояния может отставать на тик. */
  pool?: { anyBusy(): boolean };
}

export type GitActionsState = GitActionsStore & SseTransport;

function sendFailure(res: ServerResponse, f: GitActionFailure): void {
  sendJson(res, f.status, {
    ok: false,
    error: f.error,
    ...(f.detail ? { detail: f.detail } : {}),
  });
}

/** Общие гейты: workspace и ход агента (busy). */
function preflight(s: GitActionsStore): GitActionFailure | undefined {
  if (!s.workspace) return { ok: false, status: 503, error: "workspace_unavailable" };
  if (s.busy || s.pool?.anyBusy()) return { ok: false, status: 409, error: "busy" };
  return undefined;
}

/**
 * Джейл путей: лексически внутри workspace, не protected, не скрыт политикой.
 * Существование не требуем — у `discard` worktree-файл может быть удалён.
 */
function checkPaths(base: string, req: GitActionRequest, config?: AppConfig): GitActionFailure | undefined {
  const root = resolve(base);
  for (const p of req.paths) {
    const abs = resolve(root, p);
    if (escapes(root, abs)) return { ok: false, status: 400, error: "path_not_in_changes", detail: p };
    if (matchProtectedPath(root, abs)) return { ok: false, status: 403, error: "protected_path", detail: p };
    if (hiddenReason(abs, root, apiHiddenGlobs(config))) {
      return { ok: false, status: 404, error: "not_found", detail: p };
    }
  }
  return undefined;
}

/** Чистит просроченные разрешения и держит кап висящих. */
function storeApproval(map: Map<string, GitApproval>, approval: GitApproval): void {
  const now = Date.now();
  for (const [id, a] of map) if (a.expiresAt <= now) map.delete(id);
  while (map.size >= GIT_APPROVALS_MAX) {
    const oldest = map.keys().next().value;
    if (typeof oldest !== "string") break;
    map.delete(oldest);
  }
  map.set(approval.id, approval);
}

/** `POST /api/git/approve`: валидирует и выдаёт одноразовый approvalId. */
export function handleGitApprovePost(
  req: IncomingMessage,
  res: ServerResponse,
  s: GitActionsStore,
): void {
  readJsonBody(req, s.maxBodyBytes)
    .then(async (body) => {
      if (!body) return sendJson(res, 400, { ok: false, error: "invalid body" });
      const pre = preflight(s);
      if (pre) return sendFailure(res, pre);
      const parsed = parseGitActionRequest(body);
      if ("error" in parsed) return sendFailure(res, parsed);
      const base = s.workspace as string;
      const policy = checkPaths(base, parsed, s.config);
      if (policy) return sendFailure(res, policy);
      const changes = await readChanges(base);
      if ("error" in changes) return sendFailure(res, changes);
      const plan = planGitAction(changes.files, parsed);
      if ("error" in plan) return sendFailure(res, plan);
      const staged = parsed.action === "commit" ? stagedSignature(plan.files) : undefined;
      const approval = newGitApproval(parsed, staged);
      storeApproval(s.gitApprovals, approval);
      sendJson(res, 200, {
        ok: true,
        approvalId: approval.id,
        action: approval.action,
        summary: {
          action: approval.action,
          paths: approval.paths,
          ...(approval.message !== undefined ? { message: approval.message } : {}),
        },
        expiresAt: approval.expiresAt,
      });
    })
    .catch((err: unknown) => requestError(req, res, err));
}

/** `POST /api/git/action`: потребляет approval и исполняет ровно его. */
export function handleGitActionPost(
  req: IncomingMessage,
  res: ServerResponse,
  s: GitActionsState,
): void {
  readJsonBody(req, s.maxBodyBytes)
    .then(async (body) => {
      if (!body) return sendJson(res, 400, { ok: false, error: "invalid body" });
      const pre = preflight(s);
      if (pre) return sendFailure(res, pre);
      if (s.gitActionInFlight) {
        return sendJson(res, 409, { ok: false, error: "git_action_in_progress" });
      }
      const parsed = parseGitActionRequest(body);
      if ("error" in parsed) return sendFailure(res, parsed);
      const id = typeof body.approvalId === "string" ? body.approvalId : "";
      const approval = id ? s.gitApprovals.get(id) : undefined;
      if (!approval) {
        return sendJson(res, 403, { ok: false, error: "approval_required" });
      }
      // Одноразовость: разрешение снимается до любых await.
      s.gitApprovals.delete(id);
      if (approval.expiresAt <= Date.now()) {
        return sendJson(res, 403, { ok: false, error: "approval_expired" });
      }
      if (approval.fingerprint !== gitActionFingerprint(parsed)) {
        return sendJson(res, 403, { ok: false, error: "approval_mismatch" });
      }
      const base = s.workspace as string;
      s.gitActionInFlight = true;
      try {
        const policy = checkPaths(base, parsed, s.config);
        if (policy) return sendFailure(res, policy);
        const changes = await readChanges(base);
        if ("error" in changes) return sendFailure(res, changes);
        const plan = planGitAction(changes.files, parsed);
        if ("error" in plan) return sendFailure(res, plan);
        if (
          parsed.action === "commit" &&
          approval.stagedSignature !== stagedSignature(plan.files)
        ) {
          return sendJson(res, 409, { ok: false, error: "stale_changes" });
        }
        const applied = await applyGitAction(base, plan);
        if ("error" in applied) return sendFailure(res, applied);
        if (s.gitCache) invalidateGitCache(s.gitCache);
        broadcast({ type: "git", ts: Date.now(), action: applied.action }, s);
        sendJson(res, 200, {
          ok: true,
          action: applied.action,
          paths: applied.paths,
          ...(applied.title !== undefined ? { title: applied.title } : {}),
          ...(applied.commit ? { commit: applied.commit } : {}),
        });
      } finally {
        s.gitActionInFlight = false;
      }
    })
    .catch((err: unknown) => requestError(req, res, err));
}
