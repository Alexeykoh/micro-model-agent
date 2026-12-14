/**
 * Baseline-сравнение pre-write LSP: файл на диске уже может содержать ошибки
 * (write_file прошёл на холодном сервере). Блокируем только НОВЫЕ сообщения,
 * иначе частичная правка невозможна (JR7T6Z).
 */
import { existsSync } from "fs";
import { errMsg } from "../../utils";
import type { LspClient } from "./client";
import type { LspDiagnostic, LspServerConfig } from "./types";
import { isErrorDiagnostic } from "./types";
import { classifyErrors } from "./error-classification";

export interface BaselineDeps {
  client: LspClient;
  log(event: string, meta?: Record<string, unknown>): void;
}

/** Свежие hard-ошибки черновика или null — правку можно пропустить. */
export async function freshHardErrors(
  deps: BaselineDeps,
  fullPath: string,
  baseDir: string,
  serverConfig: LspServerConfig,
  projectRoot: string,
  hard: LspDiagnostic[],
  timeoutMs: number,
): Promise<LspDiagnostic[] | null> {
  let baseline: LspDiagnostic[] = [];
  if (existsSync(fullPath) && typeof deps.client.checkFile === "function") {
    try {
      const base = await deps.client.checkFile(
        fullPath,
        baseDir,
        serverConfig,
        projectRoot,
        timeoutMs,
      );
      if (!base.inconclusive) {
        baseline = classifyErrors(
          base.diagnostics.filter(isErrorDiagnostic),
          fullPath,
          projectRoot,
        ).hard;
      }
    } catch (e) {
      deps.log(`LSP pre-write baseline failed: ${fullPath} - ${errMsg(e)}`, {
        op: "pre_write_baseline_failed",
        file: fullPath,
        error: errMsg(e),
      });
      return null;
    }
  }
  const remaining = new Map<string, number>();
  for (const d of baseline) remaining.set(d.message, (remaining.get(d.message) ?? 0) + 1);
  const fresh = hard.filter((d) => {
    const n = remaining.get(d.message) ?? 0;
    if (n > 0) {
      remaining.set(d.message, n - 1);
      return false;
    }
    return true;
  });
  if (fresh.length === 0) {
    deps.log(`LSP pre-write: allowing edit with existing errors in ${fullPath}`, {
      op: "pre_write_existing_errors",
      file: fullPath,
      errors: hard.length,
    });
    return null;
  }
  return fresh;
}
