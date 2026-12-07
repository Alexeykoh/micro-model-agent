/**
 * Жизненный цикл worktree сабагента (спека 2026-12-07-subagent-worktree-isolation §2.3).
 * Все вызовы git — через `runGit` (argv, без shell); неизвестный режим или
 * ошибка создания не откатываются на общий workspace (fail closed).
 */
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { globalMmaDir } from "../config/paths";
import { runGit } from "./git-core";
import type { SubagentIsolation } from "./subagent-isolation";

/** Шов для тестов: тот же контракт, что у `runGit`. */
export type WorktreeGit = (
  cwd: string,
  argv: string[],
) => Promise<{ ok: boolean; stderr?: string; blocked?: string }>;

export interface CreateWorktreeOptions {
  baseDir: string;
  runId: string;
  configDir?: string;
  git?: WorktreeGit;
}

export interface RemoveWorktreeOptions {
  baseDir: string;
  path: string;
  git?: WorktreeGit;
}

/** Куда кладём worktree: `<configDir>/subagent-worktrees/<runId>`. */
export function subagentWorktreeDir(runId: string, configDir?: string): string {
  return join(configDir ?? globalMmaDir(), "subagent-worktrees", runId);
}

function reason(res: { ok: boolean; stderr?: string; blocked?: string }): string {
  return res.blocked ?? res.stderr?.trim() ?? "unknown git error";
}

/** Создаёт detached worktree из HEAD. При отказе — причина, без фолбэка. */
export async function createSubagentWorktree(
  opts: CreateWorktreeOptions,
): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const path = subagentWorktreeDir(opts.runId, opts.configDir);
  const git = opts.git ?? runGit;
  const res = await git(opts.baseDir, ["worktree", "add", "--detach", path, "HEAD"]);
  if (!res.ok) return { ok: false, error: `subagent worktree add failed: ${reason(res)}` };
  return { ok: true, path };
}

/** Удаляет worktree. Отказ не роняет результат сабагента, но возвращает причину. */
export async function removeSubagentWorktree(
  opts: RemoveWorktreeOptions,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const git = opts.git ?? runGit;
  const res = await git(opts.baseDir, ["worktree", "remove", "--force", opts.path]);
  if (!res.ok) return { ok: false, error: `subagent worktree remove failed: ${reason(res)}` };
  return { ok: true };
}

export interface WorktreeRun {
  /** Базовый каталог сабагента: worktree или исходный workspace. */
  baseDir: string;
  /** Идемпотентный cleanup; отказ удаления логируется с причиной (INV-12). */
  cleanup: () => Promise<void>;
}

/**
 * Один шов для `subagent-run.ts`: создать worktree (если запрошен), вернуть
 * эффективный baseDir и cleanup. Отказ создания — ошибка до спавна, без
 * фолбэка на общий workspace.
 */
export async function startSubagentWorktree(opts: {
  isolation?: SubagentIsolation;
  baseDir: string;
  logger: { warn: (message: string) => void };
  git?: WorktreeGit;
}): Promise<{ ok: true; run: WorktreeRun } | { ok: false; error: string }> {
  if (!opts.isolation) {
    return { ok: true, run: { baseDir: opts.baseDir, cleanup: async () => {} } };
  }
  const created = await createSubagentWorktree({
    baseDir: opts.baseDir,
    runId: randomUUID().slice(0, 12),
    git: opts.git,
  });
  if (!created.ok) return created;
  let removed = false;
  return {
    ok: true,
    run: {
      baseDir: created.path,
      cleanup: async () => {
        if (removed) return;
        removed = true;
        const result = await removeSubagentWorktree({
          baseDir: opts.baseDir,
          path: created.path,
          git: opts.git,
        });
        if (!result.ok) {
          opts.logger.warn(
            `module:subagent operation:worktree.remove kind:cleanup_failed cause:${result.error}`,
          );
        }
      },
    },
  };
}
