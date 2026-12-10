/** Сессионные события, доступные тулам (план, директивы, context editing). */
export interface SessionLogPort {
  plan(event: string, detail: string, iteration?: number): void;
  directive(event: string, detail: string, iteration?: number): void;
  /** Экспериментальное редактирование контекста: одна запись на операцию. */
  contextEdit?(event: string, detail: string, iteration?: number): void;
}
