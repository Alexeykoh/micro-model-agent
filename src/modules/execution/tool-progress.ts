/**
 * Прогресс bash-вызова для stuck-детектора.
 *
 * `ToolResult.success` — это exit code процесса. Обёртка вида
 * `python -c "...subprocess.run([...])..."` печатает `code: 2`, но сама
 * выходит `0`: харнесс засчитывал такой вызов успешным и сбрасывал счётчики
 * застревания (сессия GYM-RAT: 40+ повторов alembic при `success: true`).
 *
 * Здесь только структурные признаки — без разбора текста ошибки:
 * вложенный код возврата на отдельной строке и пустой вывод.
 */
const EMBEDDED_EXIT_FAILURE_RE =
  /^[ \t]*(?:exit[ _]?code|code|returncode)[ \t]*[:=][ \t]*[1-9]\d*[ \t]*$/im;
const EMBEDDED_BRACKET_FAILURE_RE = /\[(?:exit|error) code[ \t]+[1-9]\d*\]/i;

/** Вывод содержит вложенный ненулевой код возврата (успех обёртки — ложный). */
export function hasEmbeddedExitFailure(output: string): boolean {
  if (!output) return false;
  return EMBEDDED_EXIT_FAILURE_RE.test(output) || EMBEDDED_BRACKET_FAILURE_RE.test(output);
}

/**
 * Bash-вызов не дал прогресса: пустой вывод или ложный успех обёртки.
 * Такой вызов не должен сбрасывать `iterationsOnCurrentStep`/`toolErrors`.
 */
export function isBashNonProgress(output: string): boolean {
  return output.trim().length === 0 || hasEmbeddedExitFailure(output);
}
