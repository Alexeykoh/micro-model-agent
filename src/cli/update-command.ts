// `mma update` — принудительная проверка и установка обновления MMA.
import type { Command } from "commander";
import { fileURLToPath } from "node:url";
import { t } from "../i18n/index";
import { getDefaultChannel } from "../output";
import { readMmaVersion } from "../core/version";
import { Updater } from "../modules/updater/checker";
import { isDevEntryPath } from "../modules/updater/dev-detect";
import { runManualUpdate } from "../modules/updater/manual-update";
import { setExitCode } from "./exit-code";

/** Регистрирует подкоманду `mma update`. */
export function buildUpdateCommand(program: Command): void {
  program
    .command("update")
    .description(t("cli.update"))
    .action(async () => {
      const updater = new Updater(readMmaVersion());
      const result = await runManualUpdate({
        updater,
        writeLine: (text, stream) => getDefaultChannel().writeLine(text, stream),
        canInstall: !isDevEntryPath(fileURLToPath(import.meta.url)),
      });
      if (result.status === "error" || result.status === "disabled") setExitCode(1);
    });
}
