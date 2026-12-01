/**
 * Метаданные снимка исходящего запроса: что провайдер знает о вызове, кроме
 * тела. Вынесено из `request-snapshot.ts` (правило 6: ≤300 строк).
 */
import type { LlmRequestPurpose } from "./provider";

/**
 * Допустимые значения `purpose` (спека `2026-12-01-llm-request-purpose-design.md`).
 * Список — для чтения старых логов и гейтов; поле в снимке остаётся строкой,
 * чтобы новый маркер не ломал парсер.
 */
export const REQUEST_PURPOSE_VALUES = [
  "agent",
  "title",
  "critic",
  "recovery",
  "judge",
  "compaction",
  "probe",
  "overflow",
  "chunk-query",
] as const satisfies readonly LlmRequestPurpose[];

/** Метаданные вызова, известные провайдеру (без тела запроса). */
export interface RequestSnapshotMeta {
  model: string;
  baseUrl?: string;
  stream: boolean;
  sessionId?: string;
  /** Назначение вызова; см. `LlmRequestSnapshot.purpose`. */
  purpose?: LlmRequestPurpose;
}
