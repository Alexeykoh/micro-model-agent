/** Код policy-блока guard'а широких сканов: не ошибка тула, а редирект. */
export const WIDE_SCAN_BLOCKED_CODE = "WIDE_SCAN_BLOCKED";

/** Результат тула: успех, вывод, вложения, артефакты. */
export interface ToolResult {
  success: boolean;
  output: string;
  /** Производный от защищённого содержимого (ответ субагента): контекст пометит taint. */
  taint?: boolean;
  /** Абсолютное заполнение окна субагента (не смешивается с ctxDelta). */
  context?: import("./subagent-runs").SubagentContextState;
  toolCallId?: string;
  display?: string;
  data?: Record<string, unknown>; // data: machine-readable result signature
  diff?: string;
  /**
   * Изображения, произведённые тулом (например, browser screenshot или
   * будущий рендер графика). Доставляются модели отдельным user-сообщением
   * (см. `queueToolImages`), а НЕ строкой base64 внутри `output`: в
   * `role:"tool"` content по контракту OpenAI/Jinja — только текст.
   */
  images?: import("../llm/provider").ImageUrlPart[];
  /**
   * Полноразмерные ассеты для персиста и показа (диск/веб-лента). Модель
   * получает `images` (может быть ресайзнут); вебу и истории нужны оригинальные
   * байты. Заполняется тулом, спаривается ядром в `imageRefs` после записи.
   */
  imageFiles?: import("../modules/session/image-store").ToolImageAsset[];
  /**
   * Ref'ы сохранённых картинок — заполняет ядро после персиста
   * (`SessionLogger.persistToolImages`); читают forwarder и session.jsonl.
   */
  imageRefs?: import("../modules/session/image-store").ToolImageRef[];
  /**
   * True, если `onBeforeTool` плагина отклонил вызов до запуска тула.
   * Это `success:false`, но НЕ признак сломанного действия — плагин может
   * ограждать порядок/скоуп/безопасность. Такие вызовы исключать из учёта
   * failures/retry (иначе транзиентный гард навсегда отучит агента
   * повторять корректное действие).
   */
  blocked?: boolean;
  /** Абсолютный путь сохранённого артефакта (subagent result_mode:"file"). */
  artifactPath?: string;
  /** Токены прогона субагента (атрибуция стоимости по expert_tag). */
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /**
   * Структурированная ошибка: код, повторяемость, подсказка. Отдельное
   * model-facing поле — доставляется модели компактной директивой, но НЕ
   * протекает в чат (см. `appendErrorMeta`).
   */
  errorMeta?: { code: string; retryable?: boolean; hint?: string };
}
