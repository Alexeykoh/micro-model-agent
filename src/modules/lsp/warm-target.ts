// Прогрев LSP-соединения в фоне: один на `(сервер, корень проекта)`.
// Вынесено из `write-check.ts` (правило 6): файл держал pre-write, post-write
// и прогрев, из-за чего переставал влезать в потолок при добавлении уведомлений
// о новых файлах.
import type { LspClient } from "./client";
import type { LspClientLogger } from "./client-logger";
import { warmKey, type LspHealth } from "./health";
import type { LspServerConfig } from "./types";

/** Что проверяем: файл, сервер, ключ пула и корень проекта. */
export interface CheckTarget {
  fullPath: string;
  serverConfig: LspServerConfig;
  key: string;
  projectRoot: string;
}

/** Всё, что нужно прогреву (модуль отдаёт свои инстансы). */
export interface WarmDeps {
  client: LspClient;
  health: LspHealth;
  logger: LspClientLogger | null;
  log(event: string, meta?: Record<string, unknown>): void;
}

/** Поднять соединение в фоне; cold start не блокирует запись (fail-open). */
export function warmInBackground(deps: WarmDeps, target: CheckTarget): void {
  const id = warmKey(target.key, target.projectRoot);
  if (deps.health.isWarming?.(id)) return;
  const started = Date.now();
  deps.log(`LSP warm start: ${target.key} (${target.projectRoot})`, {
    op: "warm_start",
    server: target.key,
    root: target.projectRoot,
    trigger: "write",
  });
  deps.health.warmInBackground({
    key: target.key,
    id,
    warm: () => deps.client.warmup(target.serverConfig, target.projectRoot),
    onSuccess: () =>
      deps.log(`LSP ready: ${target.key} in ${Date.now() - started}ms`, {
        op: "ready",
        server: target.key,
        root: target.projectRoot,
        durMs: Date.now() - started,
        trigger: "write",
      }),
    onError: (msg) => {
      deps.health.warn(deps.logger, target.fullPath, msg);
      const failure = deps.health.recordFailure(target.key, target.serverConfig, msg);
      deps.log(
        `LSP warm failed: ${target.key} in ${Date.now() - started}ms — ${msg}` +
          (failure.blocked ? ` (next attempt in ${Math.ceil(failure.retryInMs / 1000)}s)` : ""),
        {
          op: "warm_failed",
          server: target.key,
          root: target.projectRoot,
          durMs: Date.now() - started,
          blocked: failure.blocked,
          retryInMs: failure.retryInMs,
          error: msg,
          trigger: "write",
        },
      );
    },
  });
}
