// Диагностика fail-open проб LLM: проба может молча деградировать (сеть,
// таймаут, битый ответ), но это не должно быть неотличимо от «метаданных нет».
// Bootstrap подключает приёмник к logger.debug; в тестах — прямой вызов.

/** Приёмник диагностики проб (обычно `logger.debug`). */
export type ProbeDiagnostic = (msg: string, meta?: Record<string, unknown>) => void;

let sink: ProbeDiagnostic | null = null;

/** Подключить приёмник диагностики (null — отключить). */
export function setProbeDiagnostic(fn: ProbeDiagnostic | null): void {
  sink = fn;
}

/** Отправить диагностическое сообщение пробы; приёмник не должен ломать пробу. */
export function probeDiagnostic(msg: string, meta?: Record<string, unknown>): void {
  if (!sink) return;
  try {
    sink(msg, meta);
  } catch {
    // Приёмник — сторонний логгер; его сбой не должен ронять пробу.
  }
}

/** Текст ошибки без стеков — для метаданных диагностики. */
export function probeErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
