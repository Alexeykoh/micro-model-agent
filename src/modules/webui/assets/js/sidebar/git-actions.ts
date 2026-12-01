// Client side of the Changes tab writing flow: approve → action, error text.
//
// Серверный контракт — спека `2026-12-01-web-git-actions-design` §2–3:
// `POST /api/git/approve` минтит одноразовое разрешение, `POST /api/git/action`
// его потребляет и исполняет. UI не собирает git-команды и не шлёт пути, которых
// нет в списке Changes.
import { api } from "../api.js";
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";

export type GitActionName = "stage" | "unstage" | "commit" | "discard";

export interface GitActionRequest {
  action: GitActionName;
  paths: string[];
  message?: string;
}

export interface GitActionResult {
  ok: boolean;
  detail: string;
  commit?: { hash: string };
}

/** Один запрос за раз: гонка кнопок не плодит approve-токены. */
let busy = false;

export function gitActionBusy(): boolean {
  return busy;
}

/** Машинный код сервера → готовая строка интерфейса (все ключи в en/ru). */
const ERROR_KEYS: Record<string, string> = {
  busy: "web.git.err_busy",
  git_action_in_progress: "web.git.err_busy",
  approval_required: "web.git.err_approval",
  approval_expired: "web.git.err_approval",
  approval_mismatch: "web.git.err_approval",
  git_actions_unavailable_in_daemon: "web.git.err_daemon",
  message_required: "web.git.message_required",
  message_too_long: "web.git.message_too_long",
  nothing_staged: "web.git.no_staged",
  not_staged: "web.git.err_stale",
  path_not_in_changes: "web.git.err_stale",
  stale_changes: "web.git.err_stale",
  not_discardable: "web.git.not_discardable",
  not_a_repo: "web.git.err_no_repo",
  protected_path: "web.git.err_protected",
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

/** Текст отказа: известный код — перевод, иначе detail от git в шаблоне. */
function failureDetail(data: unknown): string {
  const rec = record(data);
  const code = rec && typeof rec.error === "string" ? rec.error : "";
  const detail = rec && typeof rec.detail === "string" ? rec.detail : "";
  const key = ERROR_KEYS[code];
  if (key) return t(key);
  if (detail) return t("web.git.action_failed", { detail });
  return t("web.git.error");
}

/** Двухшаговый вызов. Возвращает готовый текст ошибки для строки статуса. */
export async function performGitAction(req: GitActionRequest): Promise<GitActionResult> {
  if (busy) return { ok: false, detail: t("web.git.busy") };
  busy = true;
  try {
    const approved = await api<Dict>("/api/git/approve", { method: "POST", body: req });
    if (!approved.ok || !approved.data) return { ok: false, detail: failureDetail(approved.data) };
    const id = typeof approved.data.approvalId === "string" ? approved.data.approvalId : "";
    if (!id) return { ok: false, detail: t("web.git.error") };
    const done = await api<Dict>("/api/git/action", {
      method: "POST",
      body: { ...req, approvalId: id },
    });
    if (!done.ok || !done.data) return { ok: false, detail: failureDetail(done.data) };
    const commit = record(done.data.commit);
    const hash = commit && typeof commit.hash === "string" ? commit.hash : "";
    return { ok: true, detail: "", ...(hash ? { commit: { hash } } : {}) };
  } finally {
    busy = false;
  }
}
