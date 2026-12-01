// Сигнал `config_degraded` до создания сессии (INV-15): конфиг читается раньше
// логгера и сессии, поэтому след — в шину вывода (`app.jsonl`/stderr) с
// машинными полями. Отдельный модуль без тяжёлых импортов: его использует и
// `cli/main.ts` в catch пробника доменов, где второй сбой импорта недопустим.
import { defaultOutputBus } from "../output";
import { t } from "../i18n/index";

/**
 * Оставляет `config_degraded` с операцией и причиной. Значения конфига в
 * причину не попадают: её формирует вызывающий из кода ошибки.
 */
export function reportConfigDegraded(operation: string, cause: string): void {
  defaultOutputBus.log(
    "warn",
    "module:config",
    t("config.degraded_warning", { operation, error: cause }),
    {
      signal: "config_degraded",
      source: "module:config",
      operation,
      kind: "degraded",
      cause,
      recoverable: true,
    },
  );
}
