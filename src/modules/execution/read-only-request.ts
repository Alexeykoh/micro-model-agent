/**
 * Классификация хода «только чтение / объяснение» для soft-nudge execution.
 *
 * Не заменяет системный промпт и не блокирует тулы: единственное решение,
 * которое она принимает, — подавлять ли `read_only_streak` («правь файл»).
 * Мутационный глагол всегда выигрывает у обзорного: «проверь и исправь» —
 * это не read-only.
 */
const REVIEW_RE =
  /(расскажи|покажи|объясни|пересмотри|проверь|сравни|найди|что такое|как работает|почему|summary|review|inspect|check|show|tell|what is|how does|why)/i;

const MUTATION_RE =
  /(исправь|почини|добавь|создай|удали|переименуй|обнови|измени|внедри|реализуй|напиши|отредактируй|сделай|сделать|выполни|выполнить|приступай|приступить|займись|реши|fix|add|create|remove|rename|update|edit|implement|refactor|write|\bdo\b|\bmake\b)/i;

/** True, если текст просит только посмотреть/объяснить и не просит менять. */
export function isReadOnlyRequest(text: string): boolean {
  return REVIEW_RE.test(text) && !MUTATION_RE.test(text);
}

/**
 * Обновляет намерение хода. Steering без глаголов («я про фронтенд задачи»)
 * не сбрасывает намерение, заданное первым сообщением; явный мутационный
 * глагол всегда переводит ход в рабочий режим.
 */
export function nextReadOnlyIntent(previous: boolean, text: string): boolean {
  if (MUTATION_RE.test(text)) return false;
  if (REVIEW_RE.test(text)) return true;
  return previous;
}
