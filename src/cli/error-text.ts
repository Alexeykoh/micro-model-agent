// Текст фатальной ошибки CLI: человеку — причина, --verbose — ещё и стек.
import { errMsg } from "../utils";

/**
 * Bun в transpiled-коде кладёт в `err.stack` шапку «Error» без сообщения,
 * поэтому стек как основной вывод даёт «Error\n at …» вместо причины.
 */
export function cliErrorText(err: unknown, verbose = false): string {
  const message = errMsg(err);
  const stack = err instanceof Error ? err.stack : undefined;
  return verbose && stack ? `${message}\n${stack}` : message;
}
