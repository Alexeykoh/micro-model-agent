/**
 * Серия молчания — индикатор того, что пользователь ничего не видит: подряд
 * идущие пакеты тулов, в которых ассистент не сказал ни слова.
 *
 * Счётчик живёт в пределах хода: серия прерывается видимым пользователю
 * текстом (в том числе ответом без вызовов тулов) и не переживает границу
 * хода. Иначе тишина, замеченная в прошлом ходе, убивала новый запрос
 * пользователя на первом же пакете (ses_mwc2p7hh_…, 2026-11-11).
 */
import type { LoopState } from "./loop-state";
import { clearDirective, type DirectiveSink } from "./directives";
import { HARD_STOP_SILENT_BATCHES, SILENT_HARD_STOP_MS } from "./constants";

/**
 * Начало серии молчания. WeakMap, а не поле `LoopState`: файл состояния на
 * потолке размера (правило 6), а время нужно только этому модулю.
 */
const silentSince = new WeakMap<LoopState, number>();

/** Отметить молчаливый пакет; первый в серии запускает таймер. */
export function noteSilentBatch(state: LoopState, now = Date.now()): void {
  if (!silentSince.has(state)) silentSince.set(state, now);
}

/** Сколько миллисекунд длится текущая тишина (0 — серии нет). */
export function silentForMs(state: LoopState, now = Date.now()): number {
  const started = silentSince.get(state);
  return started ? Math.max(0, now - started) : 0;
}

/**
 * Пора ли обрывать молчаливую серию. Основной критерий — время: быстрый
 * локальный агент набирает 14 пакетов за минуту, и счётчик обрывал полезную
 * работу (ses_mxnazmfq). Число пакетов — только резерв от совсем мелких петель.
 */
export function silentStopDue(state: LoopState, now = Date.now()): boolean {
  return silentForMs(state, now) >= SILENT_HARD_STOP_MS ||
    state.consecutiveSilentBatches >= HARD_STOP_SILENT_BATCHES;
}

/**
 * Обнулить серию молчания и снять директиву «скажи, что делаешь»: условие
 * директивы (пользователь не слышал модели) перестало выполняться.
 */
export function resetSilenceStreak(state: LoopState, sink: DirectiveSink): void {
  state.consecutiveSilentBatches = 0;
  silentSince.delete(state);
  state.narrationNudged = false;
  clearDirective(sink, "narration");
}
