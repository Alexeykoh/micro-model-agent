/**
 * Текстовая разметка вызова тула в tool-less финале.
 *
 * Когда инструменты отключены, часть моделей всё равно печатает
 * `<tool_call>…</tool_call>` вместо статуса. Харнесс не должен принимать
 * такую разметку за финальный ответ: пользователь видит обещание вместо
 * отчёта о ходе. Детект и удаление — здесь (turn-output держится ≤300 строк).
 */
const BLOCK_RE = /<tool_call>[\s\S]*?<\/tool_call>|<function\b[\s\S]*?<\/function>/gi;
const MARKER_RE = /<tool_call>|<\|tool_call\|>|<function\s*=/i;
const STRAY_TAG_RE = /<\/?(?:tool_call|function)\b[^>]*>/gi;
const PIPE_TAG_RE = /<\|tool_call(?:_end)?\|>/gi;

/** True, если в тексте есть хоть один маркер вызова инструмента. */
export function hasToolCallMarkup(text: string): boolean {
  return MARKER_RE.test(text);
}

/** Удаляет разметку вызова; остальной текст (статус) сохраняется. */
export function stripToolCallMarkup(text: string): string {
  return text
    .replace(BLOCK_RE, "")
    .replace(STRAY_TAG_RE, "")
    .replace(PIPE_TAG_RE, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
