/**
 * Публичный контракт `mma-web-ui`: плагин описывает данные (`UiNode`), а не
 * разметку, а веб сам решает, как их показать. Это закрытый набор узлов —
 * расширение возможно только новой версией ядра, а не произвольным HTML.
 */

/** Кнопка внутри узла `actions`. */
export interface UiAction {
  /** Стабильный id внутри блока: по нему приходит клик. */
  id: string;
  label: string;
  style?: "default" | "primary" | "danger";
  /** Текст подтверждения; без него действие идёт сразу. */
  confirm?: string;
}

/** Закрытый союз узлов блока. */
export type UiNode =
  | { kind: "text"; text: string }
  | { kind: "markdown"; text: string }
  | { kind: "code"; text: string; lang?: string }
  | { kind: "kv"; rows: Array<{ key: string; value: string }> }
  | { kind: "list"; items: UiNode[]; ordered?: boolean }
  | { kind: "table"; columns: string[]; rows: string[][] }
  | { kind: "callout"; tone: "info" | "warn" | "error"; title?: string; text: string }
  | { kind: "progress"; value: number; max?: number; label?: string }
  | { kind: "cards"; columns?: 2 | 3 | 4; cards: UiCard[] }
  | { kind: "actions"; actions: UiAction[] };

/**
 * Карточка-метрика для сетки `cards` (погода, статусы, счётчики). Иконка —
 * имя из закрытого набора веба; неизвестное имя просто не рисуется.
 */
export interface UiCard {
  icon?: string;
  title: string;
  value?: string;
  detail?: string;
  tone?: "info" | "warn" | "error";
}

/** Куда крепится блок: лента или карточка тула (по `toolCallId`). */
export type UiAnchor = "feed" | { tool: string };

/** Серверный конверт блока; `id` — адресат update/remove и кнопок. */
export interface UiBlock {
  schema: 1;
  id: string;
  sessionId: string;
  /** Имя плагина — только для диагностики, в UI не показывается. */
  plugin: string;
  anchor: UiAnchor;
  node: UiNode;
  ts: number;
  /** Узел упёрся в лимиты и был усечён (клиент рисует dim-пометку). */
  truncated?: boolean;
}

/** Запрос на действие из блока (клик по `UiAction`). */
export interface WebActionRequest {
  sessionId: string;
  blockId: string;
  actionId: string;
}

/**
 * Узкий мост в чат `mma web`, который диспетчер плагинов подмешивает в
 * контекст хука как `ctx.webUi`. Без моста (REPL/one-shot/serve) вызовы
 * безопасно возвращают `null`/`false`.
 */
export interface WebUiBridge {
  /** Мост есть только в `mma web`. */
  available(): boolean;
  /** Добавить блок; возвращает id или null, если моста нет. */
  emit(node: UiNode, opts?: { sessionId?: string; anchor?: UiAnchor }): string | null;
  /** Заменить узел существующего блока (стриминг прогресса). */
  update(id: string, node: UiNode): boolean;
  /** Убрать блок из ленты (и записать tombstone). */
  remove(id: string): boolean;
}

/**
 * Внутренняя фабрика: диспетчер привязывает мост к имени плагина и сессии
 * хука, чтобы `emit` не требовал служебных полей от самого плагина.
 */
export interface WebUiBridgeBinder {
  bind(plugin: string, sessionId?: string): WebUiBridge;
}

/** Итог вызова `onWebAction`: клиенту важно отличать «нет обработчика». */
export type WebActionOutcome = "ok" | "no_plugin" | "no_handler";
