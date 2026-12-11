/**
 * Синхронизация директивы `repeated_call` со структурным детектором повторов.
 *
 * Директива «ты повторяешь один и тот же вызов» — стоящая: пока сигнал есть, она
 * в контексте; как только подход сменился, её надо снять, иначе модель продолжает
 * читать «ответь сейчас» после успешного другого действия. Вынесено из
 * `loop-llm.ts`, чтобы условие было проверяемым юнит-тестом (правило ≤300).
 */
import { clearDirective, issueDirective, type DirectiveSink } from "./directives";

const REPEATED_CALL_TEXT =
  "You just called the same tool with identical arguments. If the task is done, answer with a final text response NOW. If the command failed, try a different approach.";

/** Ставит директиву при повторе и снимает её, когда повтор больше не наблюдается. */
export function syncRepeatedCallDirective(sink: DirectiveSink, repeated: boolean): void {
  if (repeated) issueDirective(sink, "repeated_call", REPEATED_CALL_TEXT);
  else clearDirective(sink, "repeated_call");
}
