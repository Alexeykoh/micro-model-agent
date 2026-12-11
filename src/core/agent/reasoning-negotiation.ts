/**
 * LM-1/2: согласование уровня reasoning с объявленным списком.
 *
 * Декларация — авторитет (INV-R12): живая проба больше не запрещает уровень.
 * Провайдеры вроде llama.cpp отклоняют неизвестный `reasoning` целиком,
 * поэтому уровень проецируется на объявленные значения (`projectLevel`).
 */
import type { ReasoningLevel } from "../../config/types";

export type ReasoningNegotiationCause = "no granular levels" | null;

/**
 * Возвращает уровень или undefined, если его нельзя отправлять.
 * @param requested запрошенный уровень (auto-политика или fixed-конфиг)
 * @param declaredLevels объявленные эндпоинтом granular-уровни
 */
export function negotiateReasoningLevel(
  requested: ReasoningLevel | undefined,
  declaredLevels: readonly string[] | undefined,
): { level: ReasoningLevel | undefined; cause: ReasoningNegotiationCause } {
  if (!requested || requested === "none") return { level: requested, cause: null };
  if (declaredLevels !== undefined && declaredLevels.length === 0) {
    return { level: undefined, cause: "no granular levels" };
  }
  return { level: requested, cause: null };
}
