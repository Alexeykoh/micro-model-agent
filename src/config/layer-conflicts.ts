/**
 * Общая семантика владения ключом между patch-слоями (INV-BC-3/7).
 *
 * Один helper для build-манифеста и config profile: managed не ослабляется
 * локальным; внутри одного `(originRank, order)` разные значения — конфликт,
 * одинаковые значения — детерминированное перекрытие без ошибки.
 */
export interface ConflictLayerView {
  origin: string;
  order: number;
  values: Record<string, unknown>;
}

export interface LayerConflict {
  key: string;
  code: "managed-conflict" | "key-conflict";
  message: string;
}

/** Конфликты владельцев ключей; порядок — порядок первого владельца. */
export function findLayerConflicts<L extends ConflictLayerView>(
  layers: readonly L[],
  originRank: (origin: string) => number,
  isManaged: (layer: L) => boolean = (layer) => layer.origin === "managed",
): LayerConflict[] {
  const byKey = new Map<string, L[]>();
  for (const layer of layers) {
    for (const key of Object.keys(layer.values)) {
      const owners = byKey.get(key) ?? [];
      owners.push(layer);
      byKey.set(key, owners);
    }
  }
  const conflicts: LayerConflict[] = [];
  for (const [key, owners] of byKey) {
    if (owners.length < 2) continue;
    if (owners.some(isManaged) && owners.some((layer) => !isManaged(layer))) {
      conflicts.push({
        key,
        code: "managed-conflict",
        message: `local layer cannot weaken managed key "${key}"`,
      });
      continue;
    }
    const groups = new Map<string, ConflictLayerView[]>();
    for (const layer of owners) {
      const groupKey = `${originRank(layer.origin)}:${layer.order}`;
      const group = groups.get(groupKey) ?? [];
      group.push(layer);
      groups.set(groupKey, group);
    }
    for (const group of groups.values()) {
      const values = new Set(group.map((layer) => JSON.stringify(layer.values[key])));
      if (group.length > 1 && values.size > 1) {
        conflicts.push({
          key,
          code: "key-conflict",
          message: `key "${key}" has equal order with different values`,
        });
      }
    }
  }
  return conflicts;
}
