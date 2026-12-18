// Ручное обновление (`mma update`): принудительная проверка и установка релиза.
//
// Отдельно от фонового `UpdaterModule`: команда игнорирует `updater.enabled`
// и `checkOnStart` (пользователь попросил проверить явно) и всегда сообщает
// итог в терминал, а не в SSE/лог.
import type { InstallProgressFn } from "./archive";
import type { Updater } from "./checker";
import { extractLatestChangelog, readChangelog } from "./changelog-reader";
import { classifyInstallError, installFailureText } from "./messages";
import { installScriptCommand } from "./release";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { t } from "../../i18n/index";
import { pc } from "../../ui/colors";

/** Итог ручного обновления для CLI (код возврата ставит вызывающий). */
export type ManualUpdateStatus = "up-to-date" | "installed" | "disabled" | "error";

export interface ManualUpdateResult {
  status: ManualUpdateStatus;
  current: string;
  latest?: string;
  installed?: string;
  error?: string;
}

export interface ManualUpdateOptions {
  updater: Updater;
  /** Куда печатать строки (CLI-канал; тесты подставляют массив). */
  writeLine: (text: string, stream?: "stdout" | "stderr") => void;
  /** false — dev-прогон/установка запрещена: проверяем, но не ставим. */
  canInstall?: boolean;
  /** Платформа для подсказки установщика (тесты, кастомные окружения). */
  platform?: string;
  onProgress?: InstallProgressFn;
}

/**
 * Проверяет манифест релиза и при наличии новой версии скачивает и
 * активирует её. Никогда не бросает: ошибки возвращаются статусом и текстом.
 */
export async function runManualUpdate(opts: ManualUpdateOptions): Promise<ManualUpdateResult> {
  const { updater } = opts;
  const platform = opts.platform ?? process.platform;
  const current = updater.getCurrentVersion();
  opts.writeLine(t("updater.checking"));
  const check = await updater.check();
  if (check.error) {
    const cause = classifyInstallError(check.error, updater.getInstallRoot());
    opts.writeLine(pc.red(t("updater.check_error", { error: cause })), "stderr");
    return { status: "error", current, error: check.error };
  }
  const latest = check.latest ?? current;
  if (!check.updateAvailable || !check.latest) {
    opts.writeLine(t("updater.up_to_date", { current, latest }));
    return { status: "up-to-date", current, latest };
  }
  if (opts.canInstall === false) {
    opts.writeLine(
      pc.yellow(
        t("updater.dev_unavailable", {
          current,
          latest,
          cmd: installScriptCommand(platform),
        }),
      ),
      "stderr",
    );
    return { status: "disabled", current, latest };
  }
  opts.writeLine(t("updater.installing", { current, latest }));
  const leftover: string[] = [];
  const result = await updater.install(opts.onProgress, (names) => leftover.push(...names));
  if (!result.success) {
    const error = result.error ?? "";
    opts.writeLine(
      pc.red(installFailureText(latest, error, updater.getInstallRoot(), platform)),
      "stderr",
    );
    return { status: "error", current, latest, error };
  }
  const installed = result.installed ?? latest;
  opts.writeLine(
    pc.green(
      t("updater.installed", {
        current,
        latest: installed,
        changelog: changelogBlock(updater, installed),
      }),
    ),
  );
  if (leftover.length > 0) {
    opts.writeLine(pc.dim(t("updater.cleanup_deferred", { versions: leftover.join(", ") })));
  }
  return { status: "installed", current, latest: installed, installed };
}

/**
 * Секция changelog именно установленной версии: сначала читаем CHANGELOG.md
 * из нового каталога версии (там уже есть запись релиза), иначе — из текущей
 * установки. Чужую секцию (версия не совпала) не показываем.
 */
function changelogBlock(updater: Updater, installed: string): string {
  const fromVersion = join(updater.getInstallRoot(), "versions", installed, "CHANGELOG.md");
  const candidates = [readFileIfExists(fromVersion), readChangelog("micro-models-agent")];
  for (const raw of candidates) {
    if (!raw) continue;
    const entry = extractLatestChangelog(raw);
    if (entry?.includes(`## [${installed}]`)) {
      return pc.cyan(`\n${t("cli.changelog_title", { version: installed })}\n`) + entry;
    }
  }
  return "";
}

function readFileIfExists(path: string): string | null {
  try {
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  } catch {
    return null;
  }
}
