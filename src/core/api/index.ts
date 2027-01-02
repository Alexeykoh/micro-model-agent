/**
 * Публичный API ядра для модулей (INV-3).
 *
 * Модуль вправе зависеть только от этого фасада, а не от внутренностей
 * `core/agent/*`. Здесь — ровно те функции/типы, что модулям реально нужны;
 * список растёт по мере перевода модулей (W4), но остаётся узким.
 *
 * Стережёт `tests/arch/module-boundaries.test.ts`: модуль не импортирует
 * `core/agent` напрямую (allowlist пуст).
 */

// Утилиты наблюдаемости/вывода, нужные модулям (webui/service/critic).
export { redactContextSecrets } from "../agent/context-log";
export { summarizeToolArgs } from "../agent/tool-output";
// Структурный ключ аргументов тула (execution/stuck-detector).
export { canonicalArgsKey } from "../agent/canonical-args";
// RCV-1: классификация ошибок валидации для recovery-модуля.
export { isPolicyBlock, isValidationFailure } from "../agent/validation-failure";
// RCV-9: тип состояния цикла для recovery-модуля (только тип, рантайм-цикла нет).
export type { LoopState } from "../agent/loop-state";
// Калибровка контекста (context-модуль).
export { ContextCalibrator, isImplausibleJump } from "../agent/context-calibration";
export type { CalibrationState } from "../agent/context-calibration";
// Тип агента для раннеров/веб-поверхностей (только тип — рантайм-цикла нет).
export type { Agent } from "../agent";
// Мягкий reload источников (`/reload` на проводных поверхностях): тип отчёта.
export type { ReloadSourcesResult } from "../sources-reload";
// Vision-порт для модуля документов (INV-D7): ресайз + data URL из ядра.
export type { ImageResizePort, PreparedVisionImage } from "./image-resize";
export { coreImageResize } from "../vision-image";
export type { SendMode, SteerItem, SteerPort, SteerEvent } from "./steer";
// Evidence Handle (2026-12-07): факты по непрозрачному хендлу и общий нормализатор.
export type {
  EvidenceFact,
  EvidenceIndex,
  EvidencePort,
  EvidenceSection,
} from "./evidence";
export {
  amountWindow,
  currencyOf,
  findDateSpans,
  findRateSpans,
  isDateLike,
  isRateLike,
  normalizeFactText,
  parseAmount,
  stripAmountSeparators,
} from "./evidence-normalize";
export type { ParsedAmount, Span } from "./evidence-normalize";
