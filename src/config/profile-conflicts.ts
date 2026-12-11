/**
 * Конфликты слоёв config profile: managed не ослабляется локальным (INV-BC-7),
 * равный order с разными значениями — ошибка. Семантика — общий helper
 * `config/layer-conflicts.ts`; здесь только адаптация к типам профиля.
 */
import { findLayerConflicts } from "./layer-conflicts";
import {
  ORIGIN_RANK,
  isManagedLayer,
  type ConfigProfileIssue,
  type ConfigProfileLayer,
  type ProfileOrigin,
} from "./profile-types";

/** Добавляет `managed-conflict`/`key-conflict` по карте владельцев ключей. */
export function checkLayerConflicts(
  layers: readonly ConfigProfileLayer[],
  issues: ConfigProfileIssue[],
): void {
  const conflicts = findLayerConflicts(
    layers,
    (origin) => ORIGIN_RANK[origin as ProfileOrigin] ?? 0,
    isManagedLayer,
  );
  for (const conflict of conflicts) {
    issues.push({
      code: conflict.code,
      path: `layers.${conflict.key}`,
      message: conflict.message,
    });
  }
}
