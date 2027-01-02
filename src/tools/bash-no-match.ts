/**
 * Классификация нормальных отрицательных результатов read-only проб.
 *
 * `findstr`/`dir`/`reg query`/`Select-String` возвращают exit 1, когда ничего
 * не нашли. Это валидный ответ разведки, а не сбой инструмента: считать его
 * провалом значит набирать failed batches и обрывать ход `stalled` посреди
 * задачи (ses_myeoe4oz: 16 ложных failed batches из 22).
 */

/** Команды, для которых ненулевой код без ошибки синтаксиса = «не найдено». */
const PROBE_RE = /\b(?:findstr|dir|where|reg\s+query|select-string|get-childitem|gci|test-path|grep|rg)\b/i;

/** Настоящие ошибки: синтаксис, отсутствие команды, доступ, парсер. */
const HARD_ERROR_RE =
  /(?:не является внутренней или внешней|is not recognized as an internal or external|неожиданный|was unexpected at this time|ParserError|Исключение при вызове|CommandNotFoundException|Access is denied|Отказано в доступе|is not recognized as the name|недопустимый параметр|invalid switch|invalid argument|cannot bind argument)/i;

/** Маркеры нормального отрицательного ответа (RU/EN, cmd/PowerShell). */
const NEGATIVE_RE =
  /(?:не удается найти указанный файл|cannot find (?:the )?file|cannot find (?:the )?path|the system cannot find|поиск завершен:\s*найдено совпадений:\s*0|найдено совпадений:\s*0|no matches|0 matches|не найдено|found 0|no items)/i;

/** true, если команда — read-only проба, а результат — ожидаемое «не найдено». */
export function classifyNoMatch(command: string, code: number | null, output: string): boolean {
  if (code === 0 || code === null) return false;
  if (!command || !PROBE_RE.test(command)) return false;
  const text = (output ?? "").trim();
  if (HARD_ERROR_RE.test(text)) return false;
  if (text.length === 0) return true;
  return NEGATIVE_RE.test(text);
}
