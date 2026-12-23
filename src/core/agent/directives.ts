/**
 * Реестр директив харнесса, переживающих компакцию (§1.5 аудита).
 *
 * Директивы харнесса («остановись и ответь честно», «сведи поиск к результату»,
 * «тул отключён») вставляются в контекст как `<system-summary>`. Компакция
 * вырезала **все** `<system-summary>` из удерживаемого хвоста, а one-shot флаги
 * при этом не сбрасывались: директива, вытесненная из контекста, больше никогда
 * не отправлялась — модель её просто не видела.
 *
 * Решение: директива ставится не «одноразово», а как **стоящая** — реестр
 * хранит `id → текст`, и компакция возвращает все стоящие директивы в контекст
 * одним сообщением. Условие директивы (стрик сбросился) снимает её из реестра.
 */
/** Идентификаторы директив харнесса. */
export type DirectiveId =
  | "duplicate"
  | "repeated_call"
  | "failed_batches"
  | "research"
  | "tool_disabled"
  | "cycle"
  | "artifact_churn"
  | "question_batch"
  | "consecutive_failures"
  | "narration"
  | "truncated"
  | "stalled"
  | "soft_budget";

/**
 * Минимальный контракт приёмника директивы. Опциональные методы — потому, что
 * тестовые заглушки контекст-менеджера их не содержат.
 */
export interface DirectiveSink {
  addMessage(message: { role: "user"; content: string }): void;
  setStandingDirective?: (id: string, text: string) => void;
  getStandingDirective?: (id: string) => string | undefined;
  /** Прямой доступ к реестру (ContextManager), чтобы не добавлять метод-дубль. */
  standingDirectives?: ReadonlyMap<string, string>;
  clearStandingDirective?: (id: string) => void;
  /**
   * Вычёркивает сообщение снятой директивы из активной истории (S4). Пока
   * директива стоит, её `<system-summary>` уже в контексте; если условие снялось,
   * сообщение должно уйти, иначе модель продолжает читать «сдайся» после успеха.
   */
  supersedeDirective?: (id: string) => void;
}

/**
 * Ставит директиву: сообщение в контекст + регистрация как стоящей (переживёт
 * компакцию). Повторная выдача той же директивы обновляет текст, а не
 * добавляет второе сообщение.
 */
export function issueDirective(sink: DirectiveSink, id: DirectiveId, text: string): void {
  // Тот же текст уже стоит — no-op: не режем и не добавляем сообщение в
  // историю, иначе повторный сигнал ломает prompt-cache префикс.
  const standing = sink.getStandingDirective?.(id) ?? sink.standingDirectives?.get(id);
  if (standing === text) return;
  // Повторная выдача — supersede: вычёркиваем прошлое сообщение директивы
  // (пока в реестре ещё старый текст), затем ставим новое. Иначе каждый
  // повторный сигнал (`repeated_call`) добавлял ещё одну копию в историю.
  sink.supersedeDirective?.(id);
  sink.setStandingDirective?.(id, text);
  sink.addMessage({ role: "user", content: `<system-summary>${text}</system-summary>` });
}

/**
 * Снимает директиву: условие перестало выполняться (стрик сбросился).
 * Сначала вычёркиваем сообщение из активной истории (нужно сверить с текстом в
 * реестре), затем снимаем регистрацию.
 */
export function clearDirective(sink: DirectiveSink, id: DirectiveId): void {
  sink.supersedeDirective?.(id);
  sink.clearStandingDirective?.(id);
}
