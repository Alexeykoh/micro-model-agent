/** Максимум строк в превью вывода тулов. */
export const MAX_PREVIEW_LINES = 15;
/**
 * Упавшая команда режется иначе: у Python/Node traceback исключение всегда в
 * конце, поэтому head-only превью прячет ровно то, что нужно модели для
 * починки (сессия GYM-RAT: `... (19 more lines)` вместо InvalidCatalogName).
 */
export const FAILURE_HEAD_LINES = 20;
/** Хвост упавшей команды — там итоговая ошибка раннера/интерпретатора. */
export const FAILURE_TAIL_LINES = 60;
