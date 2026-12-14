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

/**
 * Начало ответа — обещание будущего действия («Продолжаю…», «Сначала соберу…»),
 * а не отчёт. Такие ответы появляются в tool-less финале, когда инструментов уже
 * нет: пользователь видит план, который никто не выполнит (ses_mxnazmfq).
 */
const PROMISE_START_RE =
  /^\s*(?:[-*•]\s*)?(продолжаю|продолжу|сейчас|сначала|далее|дальше|начну|приступ|соберу|запущу|попробую|проверю|сделаю|буду|i['’]ll|i will|next|now|first|let me|going to)(?![а-яёa-z])/i;

/** Признаки отчёта: сделанное/оставшееся/проверенное. */
const STATUS_RE =
  /(сделано|готово|выполнен|завершен|проверен|пройден|зелён|зелен|осталось|не сделано|не проверено|провал|ошибк|passed|failed|done|remaining|completed|verified)/i;

/** True, если ответ — только обещание действия и в нём нет ни одного статуса. */
export function isPromiseOnly(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 600) return false;
  const firstSentence = trimmed.split(/[.!?\n]/, 1)[0] ?? "";
  return PROMISE_START_RE.test(firstSentence) && !STATUS_RE.test(trimmed);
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
