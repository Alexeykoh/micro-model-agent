/**
 * Глубокая проекция структуры (строки в объектах/массивах) + field-aware
 * подсказки по именам полей. Вынесено из `project.ts` (правило ≤300).
 */
import type { DataClass, EgressHit, EgressSurface, EgressTokenRef } from "./types";
import { fieldClassFor, normalizeFieldName } from "./field-rules";
import { projectText, type FieldHint, type ProjectPolicy } from "./project";

/** Результат глубокой проекции произвольной структуры. */
export interface Projected<T> {
  messages: T;
  changed: boolean;
  audited: boolean;
  stats: Partial<Record<DataClass, number>>;
  tokens: EgressTokenRef[];
}

/** Где лежит спроецированная строка (U21). */
export interface HitLocator {
  surface: EgressSurface;
  messageIdx?: number;
  role?: string;
  tool?: string;
}

/** Параметры глубокой проекции: приёмник позиций и локатор строки. */
export interface ProjectDeepOptions {
  sink?: (hit: EgressHit) => void;
  locator?: (path: ReadonlyArray<string | number>) => HitLocator;
}

/** Путь строки в структуре → короткое поле (`content.0.text`). */
function fieldOf(path: ReadonlyArray<string | number>): string | undefined {
  if (path.length === 0) return undefined;
  // `projectDeep` часто получает сам массив сообщений: [idx, "content", …].
  const skip =
    (path[0] === "messages" && typeof path[1] === "number") || typeof path[0] === "number"
      ? path[0] === "messages"
        ? 2
        : 1
      : 0;
  const rest = path.slice(skip).join(".");
  return rest || undefined;
}

/** Рекурсивно спроецировать структуру (строки внутри объектов/массивов). */
export function projectDeep<T>(value: T, policy: ProjectPolicy, opts?: ProjectDeepOptions): Projected<T> {
  const stats: Partial<Record<DataClass, number>> = {};
  const tokens: EgressTokenRef[] = [];
  let changed = false;
  let audited = false;
  const dotted = [...(policy.config.sensitiveFields ?? []), ...(policy.config.secretFields ?? [])].some((f) =>
    f.includes("."),
  );
  const walk = (v: unknown, path: Array<string | number>, hint?: FieldHint): unknown => {
    if (typeof v === "string") {
      const r = projectText(v, policy, hint);
      if (r.changed) changed = true;
      if (r.audited) audited = true;
      for (const [k, n] of Object.entries(r.stats)) {
        stats[k as DataClass] = (stats[k as DataClass] ?? 0) + (n ?? 0);
      }
      tokens.push(...r.tokens);
      if (opts?.sink && r.redactions.length) {
        const loc = opts.locator?.(path) ?? { surface: "message" as EgressSurface };
        const field = fieldOf(path);
        for (const red of r.redactions) {
          opts.sink({
            ...loc,
            dataClass: red.dataClass,
            kind: red.kind,
            start: red.start,
            end: red.end,
            replacement: red.replacement,
            ...(red.outText ? { outText: red.outText } : {}),
            ...(red.preview ? { preview: red.preview } : {}),
            ...(field ? { field } : {}),
          });
        }
      }
      return r.text;
    }
    if (Array.isArray(v)) return v.map((item, i) => walk(item, [...path, i], hint));
    if (v && typeof v === "object") {
      const obj = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(obj)) {
        const fullPath = dotted ? [...path, k].filter((x) => typeof x === "string").join(".") : k;
        const cls = fieldClassFor(k, policy.config, fullPath);
        const nextHint: FieldHint | undefined = cls
          ? {
              name: k,
              cls,
              kind: cls === "secret" ? "secret:field" : `field:${normalizeFieldName(k)}`,
            }
          : hint;
        out[k] = walk(val, [...path, k], nextHint);
      }
      return out;
    }
    return v;
  };
  return { messages: walk(value, []) as T, changed, audited, stats, tokens };
}
