/**
 * Единый конструктор fail-open диагностики (INV-14/15).
 *
 * Сайт без собственного `onDiagnostic` пишет объект `Diagnostic` через `logSilent`
 * в `app.jsonl`: «сломалось» не должно выглядеть как «сказал ок». Модуль ядра не
 * вводится — это тонкая обёртка над существующим логгером.
 */
import type { Diagnostic, DiagnosticKind, Source } from "../output/types";

/** Узкий контракт логгера: тот же, что у `Logger.logSilent`. */
export type SilentLog = (
  level: "debug" | "info" | "warn" | "error",
  msg: string,
  meta?: Record<string, unknown>,
) => void;

/** Логгер, у которого есть `logSilent` (полный `Logger` подходит структурно). */
export interface DiagnosticLogger {
  logSilent: SilentLog;
}

/** Вход диагностики; `cause` обязателен для всего, кроме `ok`. */
export interface DiagnoseInput {
  source: Source;
  operation: string;
  kind: Exclude<DiagnosticKind, "ok">;
  cause: string;
  recoverable?: boolean;
  detail?: Record<string, unknown>;
}

/** Собирает `Diagnostic` по инварианту INV-14. */
export function diagnose(input: DiagnoseInput): Diagnostic {
  return {
    source: input.source,
    operation: input.operation,
    kind: input.kind,
    cause: input.cause,
    ...(input.recoverable !== undefined ? { recoverable: input.recoverable } : {}),
    ...(input.detail ? { detail: input.detail } : {}),
  };
}

/**
 * Пишет деградацию в лог (если он есть) и возвращает объект для sink-ов.
 * `skipped` — штатная ветка, поэтому `debug`; остальное — `warn`.
 */
export function logDegraded(
  log: DiagnosticLogger | undefined,
  input: DiagnoseInput,
): Diagnostic | null {
  if (!log) return null;
  const diag = diagnose(input);
  log.logSilent(input.kind === "skipped" ? "debug" : "warn", `${input.operation}: ${input.cause}`, {
    source: input.source,
    operation: input.operation,
    kind: input.kind,
    cause: input.cause,
    ...(input.detail ?? {}),
  });
  return diag;
}

/** Человеческая причина из исключения/значения. */
export function causeOf(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
