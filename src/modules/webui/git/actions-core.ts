// Пишущие git-действия вкладки Changes: разбор запроса, план и argv без шелла.
//
// Оплата долга `git-actions-ui-v2` (спека `2026-12-01-web-git-actions-design`).
// Здесь только чистая часть: тело → валидированный запрос → проверка по
// `git status` → argv. Политика путей, approval и HTTP живут в `actions-api.ts`;
// исполнение — общий `runGit` из `src/tools/git-core.ts` (единственный путь).
import { randomUUID } from "node:crypto";
import {
  parseStatusZ,
  runGit,
  type GitFileStatus,
} from "../../../tools/git-core";

/** Четыре операции вкладки; других пишущих действий у веба нет. */
export type GitAction = "stage" | "unstage" | "commit" | "discard";

/** Канонический запрос (после разбора тела). */
export interface GitActionRequest {
  action: GitAction;
  paths: string[];
  message?: string;
}

/** Отказ с HTTP-статусом и машинным кодом (UI показывает `detail`/перевод). */
export interface GitActionFailure {
  ok: false;
  status: number;
  error: string;
  detail?: string;
}

/** Проверенный план исполнения: пути из текущего status + commit-message. */
export interface GitActionPlan {
  ok: true;
  request: GitActionRequest;
  files: GitFileStatus[];
}

/** Одноразовое разрешение (approval) на точный запрос. */
export interface GitApproval {
  id: string;
  fingerprint: string;
  action: GitAction;
  paths: string[];
  message?: string;
  /** Для `commit`: отпечаток индекса на момент approve (TOCTOU-гард). */
  stagedSignature?: string;
  expiresAt: number;
}

/** TTL разрешения: как у `approve` для защищённых путей. */
export const GIT_APPROVAL_TTL_MS = 5 * 60_000;
/** Кап путей в одном запросе (список Changes уже ограничен 2000). */
export const GIT_ACTION_MAX_PATHS = 500;
/** Кап commit-message: длиннее — не осмысленный subject. */
export const GIT_COMMIT_MESSAGE_MAX = 2000;
/** Кап висящих разрешений на процесс (старые вытесняются). */
export const GIT_APPROVALS_MAX = 32;

const ACTIONS: GitAction[] = ["stage", "unstage", "commit", "discard"];

function fail(status: number, error: string, detail?: string): GitActionFailure {
  return detail ? { ok: false, status, error, detail } : { ok: false, status, error };
}

/** Путь с признаками выхода из workspace/инъекции — до membership-проверки. */
function badPath(p: string): boolean {
  if (!p || p.length > 4096) return true;
  if (p.includes("\0") || /[\x00-\x1f]/.test(p)) return true;
  if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p)) return true;
  return p.split(/[\\/]/).some((seg) => seg === "..");
}

/** Разбирает тело `POST /api/git/{approve,action}` в канонический запрос. */
export function parseGitActionRequest(body: unknown): GitActionRequest | GitActionFailure {
  if (!body || typeof body !== "object") return fail(400, "invalid body");
  const rec = body as Record<string, unknown>;
  const action = typeof rec.action === "string" ? rec.action : "";
  if (!ACTIONS.includes(action as GitAction)) return fail(400, "bad_action");
  const raw = Array.isArray(rec.paths) ? rec.paths : [];
  const paths: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || badPath(item)) return fail(400, "path_not_in_changes");
    paths.push(item);
  }
  const message = typeof rec.message === "string" ? rec.message : "";
  const req: GitActionRequest = { action: action as GitAction, paths };
  if (action === "commit") {
    const trimmed = message.trim();
    if (!trimmed) return fail(400, "message_required");
    if (trimmed.length > GIT_COMMIT_MESSAGE_MAX) return fail(400, "message_too_long");
    req.message = trimmed;
  } else {
    if (paths.length === 0) return fail(400, "paths_required");
    if (paths.length > GIT_ACTION_MAX_PATHS) return fail(400, "too_many_paths");
  }
  return req;
}

/** Канонический отпечаток: порядок путей не важен, message — важен. */
export function gitActionFingerprint(req: GitActionRequest): string {
  return JSON.stringify({
    action: req.action,
    paths: [...req.paths].sort(),
    message: req.message ?? "",
  });
}

/** Стабильный id разрешения (audit-friendly, без секретов). */
export function newGitApproval(req: GitActionRequest, stagedSignature?: string): GitApproval {
  return {
    id: `ga${Date.now().toString(36)}-${randomUUID().slice(0, 8)}`,
    fingerprint: gitActionFingerprint(req),
    action: req.action,
    paths: [...req.paths],
    ...(req.message !== undefined ? { message: req.message } : {}),
    ...(stagedSignature !== undefined ? { stagedSignature } : {}),
    expiresAt: Date.now() + GIT_APPROVAL_TTL_MS,
  };
}

/** Отпечаток индекса: commit не должен захватить файлы, которых не было при approve. */
export function stagedSignature(files: GitFileStatus[]): string {
  return files
    .map((f) => `${f.index}:${f.path}`)
    .sort()
    .join("\0");
}

/** Читает `status --porcelain=v1 -z` (только файлы; ветка не нужна). */
export async function readChanges(
  cwd: string,
): Promise<{ ok: true; files: GitFileStatus[] } | GitActionFailure> {
  const r = await runGit(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  if (r.blocked) return fail(403, "git_blocked", r.blocked);
  if (r.timedOut) return fail(504, "git_timeout");
  if (!r.ok) {
    if (/not a git repository/i.test(r.stderr)) return fail(409, "not_a_repo");
    return fail(500, "git_failed", firstLine(r.stderr));
  }
  return { ok: true, files: parseStatusZ(r.stdout) };
}

/** tracked-файл, у которого есть что терять в рабочем дереве (не untracked/A). */
export function discardable(f: GitFileStatus): boolean {
  const indexOk = f.index === " " || f.index === "M" || f.index === "D";
  return indexOk && (f.worktree === "M" || f.worktree === "D");
}

/** Проверяет запрос по актуальному status: пути существуют и стадируемы. */
export function planGitAction(files: GitFileStatus[], req: GitActionRequest): GitActionPlan | GitActionFailure {
  const byPath = new Map(files.map((f) => [f.path, f]));
  if (req.action === "commit") {
    const staged = files.filter((f) => f.index !== " " && f.index !== "?");
    if (staged.length === 0) return fail(409, "nothing_staged");
    return { ok: true, request: req, files: staged };
  }
  const picked: GitFileStatus[] = [];
  for (const path of req.paths) {
    const f = byPath.get(path);
    if (!f) return fail(400, "path_not_in_changes", path);
    if (req.action === "unstage" && (f.index === " " || f.index === "?")) {
      return fail(409, "not_staged", path);
    }
    if (req.action === "discard" && !discardable(f)) {
      return fail(409, "not_discardable", path);
    }
    picked.push(f);
  }
  return { ok: true, request: req, files: picked };
}

/** argv операции: пути — отдельными токенами после `--` (без shell). */
export function gitActionArgv(req: GitActionRequest): string[] {
  switch (req.action) {
    case "stage":
      return ["add", "--", ...req.paths];
    case "unstage":
      return ["restore", "--staged", "--", ...req.paths];
    case "discard":
      return ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...req.paths];
    case "commit":
      return ["commit", "-m", req.message ?? ""];
  }
}

/** Результат исполнения: пути/заголовок и короткий hash для commit. */
export interface GitActionApplied {
  ok: true;
  action: GitAction;
  paths: string[];
  title?: string;
  commit?: { hash: string };
}

/** Исполняет план через `runGit`; commit дополнительно читает короткий HEAD. */
export async function applyGitAction(
  cwd: string,
  plan: GitActionPlan,
): Promise<GitActionApplied | GitActionFailure> {
  const argv = gitActionArgv(plan.request);
  const timeout = plan.request.action === "commit" ? 30_000 : 10_000;
  const r = await runGit(cwd, argv, timeout);
  if (r.blocked) return fail(403, "git_blocked", r.blocked);
  if (r.timedOut) return fail(504, "git_timeout");
  if (!r.ok) return fail(500, "git_failed", firstLine(r.stderr) || firstLine(r.stdout));
  if (plan.request.action !== "commit") {
    return { ok: true, action: plan.request.action, paths: plan.request.paths };
  }
  const head = await runGit(cwd, ["rev-parse", "--short", "HEAD"]);
  return {
    ok: true,
    action: "commit",
    paths: [],
    title: plan.request.message,
    commit: { hash: head.ok ? head.stdout.trim().slice(0, 40) : "" },
  };
}

/** Первая непустая строка вывода, обрезанная до безопасной длины. */
function firstLine(text: string): string {
  const line = text.split(/\r?\n/).find((l) => l.trim()) ?? "";
  return line.trim().slice(0, 400);
}
