/**
 * Общая фабрика апдейтера для терминала и `mma web`.
 *
 * Раньше код жил в `cli/main.ts` как `startAutoUpdate`, поэтому веб-режим (где
 * `exitOnComplete=true`) его не касался — и переключатели `updater.*` в панели
 * настроек были мёртвыми. Здесь одна точка сборки: dev-гард, чтение версии и
 * проброс уведомлений одинаковы для обеих поверхностей.
 */
import { realpathSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { readMmaVersion } from "../../core/version";
import { defaultOutputBus } from "../../output";
import { errMsg } from "../../utils/error";
import type { Logger } from "../../logger/app-logger";
import { isDevEntryPath } from "./dev-detect";
import { checkPathShadowing, classifyInstall } from "../../core/install-path";
import { t } from "../../i18n/index";
import { Updater, type UpdaterDeps } from "./checker";
import { pruneStaleVersions } from "./versions";
import { UpdaterModule, type UpdaterLogger, type UpdateNotice } from "./module";
import type { UpdaterConfig } from "../../config/types";

export type { UpdatePhase, UpdateNotice } from "./module";

/** Имя пакета (для чтения CHANGELOG рядом с установкой). */
export const UPDATE_PACKAGE = "micro-models-agent";

/** Вход фабрики: конфиг + путь точки входа + хуки поверхности. */
export interface CreateUpdaterOptions {
  config: UpdaterConfig;
  /** Путь текущей точки входа — по нему определяется dev-запуск. */
  entryPath: string;
  /** Куда уходят уведомления (веб: SSE-шина). Терминал — только `logger`. */
  onNotice?: (notice: UpdateNotice) => void;
  /** Логгер терминала; по умолчанию — no-op (веб не печатает в stdout). */
  logger?: UpdaterLogger;
  /** PATH для проверки теневого `mma` (тесты; по умолчанию `process.env.PATH`). */
  pathEnv?: string;
  /** Инжектируемые зависимости апдейтера (тесты, кастомные окружения). */
  deps?: UpdaterDeps;
  /** `app.jsonl`-канал: сборка/prune не должны молчать при отказе (INV-15). */
  silent?: Pick<Logger, "logSilent">;
}

/**
 * Собирает и запускает апдейт. Возвращает `undefined`, только если сборка модуля
 * бросила (автоапдейт best-effort — ронять старт ему нельзя).
 *
 * Dev-прогон (TypeScript-точка входа, чекаут) НИКОГДА не самообновляется:
 * установка поверх пользовательского глобала из dev-дерева деструктивна. Но
 * проверку и уведомление не глушим — иначе `bun run mma web` молчит об апдейте
 * совсем (и разработчик не видит, что вышел релиз). Гейтим только установку
 * (`setInstallEnabled(false)`), проверка остаётся.
 */
export function createUpdater(opts: CreateUpdaterOptions): UpdaterModule | undefined {
  const dev = isDevEntryPath(opts.entryPath);
  try {
    const logger = opts.logger ?? quietLogger();
    const updater = new Updater(readMmaVersion(), opts.deps);
    const installRoot = updater.getInstallRoot();
    if (classifyInstall(opts.entryPath, installRoot) === "release") {
      const shadow = checkPathShadowing(installRoot, opts.pathEnv ?? process.env.PATH ?? "");
      if (shadow.shadowed && shadow.resolved) {
        logger.warn(
          t("updater.path_shadowed", {
            resolved: shadow.resolved,
            bin: join(installRoot, "bin"),
          }),
        );
      }
    }
    const module = new UpdaterModule(opts.config, updater, logger, opts.onNotice, opts.silent);
    if (dev) module.setInstallEnabled(false);
    pruneAfterRestart(updater, opts.entryPath, opts.silent);
    module.start();
    return module;
  } catch (err) {
    // Автоапдейт best-effort, но «не собрался» не должно выглядеть как «выключен».
    const cause = errMsg(err);
    opts.silent?.logSilent("warn", `updater.build: ${cause}`, {
      source: "module:updater",
      operation: "updater.build",
      kind: "failed",
      cause,
    });
    return undefined;
  }
}

/**
 * Досвистывает каталоги прошлых версий после перезапуска. При обновлении на
 * Windows каталог работающей версии занят `runtime/bun.exe`, поэтому `rm` там
 * падает с EACCES и уборка переносится на следующий запуск — здесь.
 *
 * Трогаем `~/.mma/versions` только если код запущен из самого install-root:
 * dev-прогон из репозитория не должен чистить пользовательскую установку.
 */
function pruneAfterRestart(
  updater: Updater,
  entryPath: string,
  silent?: Pick<Logger, "logSilent">,
): void {
  const root = resolve(updater.getInstallRoot());
  const entry = resolve(entryPath);
  const norm = (p: string): string => (process.platform === "win32" ? p.toLowerCase() : p);
  if (!norm(entry).startsWith(`${norm(root)}${sep}`)) return;
  const degraded = (cause: string): void =>
    silent?.logSilent("warn", `updater.prune: ${cause}`, {
      source: "module:updater",
      operation: "updater.prune",
      kind: "degraded",
      cause,
    });
  void pruneStaleVersions({
    root,
    keep: [runningVersionDir(entry)],
    onDegraded: degraded,
  })
    .then((result) => {
      // Занятые каталоги дочистятся на следующем старте — это не тишина.
      if (result.deferred.length > 0) {
        degraded(`deferred ${result.deferred.length} version dir(s)`);
      }
    })
    .catch((err: unknown) => degraded(`prune failed: ${errMsg(err)}`));
}

/**
 * Каталог версии, из которой запущен процесс. `current` — ярлык, поэтому
 * `realpath` обязателен: на POSIX каталог работающей версии удаляем, а
 * запущенный процесс потеряет лениво подгружаемые файлы.
 */
function runningVersionDir(entry: string): string {
  const appDir = dirname(entry);
  try {
    return dirname(realpathSync(appDir));
  } catch {
    return dirname(appDir);
  }
}

/** Логгер-заглушка: веб не печатает в stdout, уведомления уходят в SSE. */
function quietLogger(): UpdaterLogger {
  return { info: () => {}, warn: () => {}, error: () => {} };
}

/**
 * Логгер терминала поверх `OutputBus`. Раньше он жил инлайном в `main.ts`;
 * вынесен, чтобы веб и терминал собирали апдейтер одинаково.
 */
export function busLogger(): UpdaterLogger {
  return {
    info: (m) => defaultOutputBus.log("info", "module:updater", m),
    warn: (m) => defaultOutputBus.log("warn", "module:updater", m),
    error: (m) => defaultOutputBus.log("error", "module:updater", m),
  };
}
