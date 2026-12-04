/**
 * Конфликты слоёв config profile: managed не ослабляется локальным (INV-BC-7),
 * равный order с разными значениями — ошибка. Вынесено из валидатора, чтобы
 * правило владения жило отдельно от проверок формы значения.
 */
import {
  ORIGIN_RANK,
  isManagedLayer,
  type ConfigProfileIssue,
  type ConfigProfileLayer,
} from "./profile-types";

/** Добавляет `managed-conflict`/`key-conflict` по карте владельцев ключей. */
export function checkLayerConflicts(
  layers: readonly ConfigProfileLayer[],
  issues: ConfigProfileIssue[],
): void {
  const byKey = new Map<string, ConfigProfileLayer[]>();
  for (const layer of layers) {
    for (const key of Object.keys(layer.values)) {
      const owners = byKey.get(key) ?? [];
      owners.push(layer);
      byKey.set(key, owners);
    }
  }
  for (const [key, owners] of byKey) {
    if (owners.length < 2) continue;
    if (owners.some(isManagedLayer) && owners.some((layer) => !isManagedLayer(layer))) {
      issues.push({
        code: "managed-conflict",
        path: `layers.${key}`,
        message: `local layer cannot weaken managed key "${key}"`,
      });
      continue;
    }
    const groups = new Map<string, ConfigProfileLayer[]>();
    for (const layer of owners) {
      const groupKey = `${ORIGIN_RANK[layer.origin]}:${layer.order}`;
      const group = groups.get(groupKey) ?? [];
      group.push(layer);
      groups.set(groupKey, group);
    }
    for (const group of groups.values()) {
      const values = new Set(group.map((layer) => JSON.stringify(layer.values[key])));
      if (group.length > 1 && values.size > 1) {
        issues.push({
          code: "key-conflict",
          path: `layers.${key}`,
          message: `key "${key}" has equal order with different values`,
        });
      }
    }
  }
}
