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

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/**
 * OpenAI-совместимый tool call: `{type:"function", function:{name, arguments}}`,
 * где `arguments` — JSON-строка. Редактировать её как свободный текст нельзя:
 * JSON-экранирование (`C:\\Users\\X`) попадает в карту токенов, и ре-гидратация
 * удваивает слэши на каждом ходу (INV-D5/INV-D8).
 */
function isFunctionToolCall(obj: Record<string, unknown>): boolean {
  const fn = obj.function;
  return obj.type === "function" && isRecord(fn) && typeof fn.arguments === "string";
}

/** Спроецировать JSON-аргументы по значениям; битый/не-JSON — как текст. */
function projectJsonArguments(
  raw: string,
  path: Array<string | number>,
  hint: FieldHint | undefined,
  walk: (v: unknown, path: Array<string | number>, hint?: FieldHint) => unknown,
): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    const text = walk(raw, path, hint);
    return typeof text === "string" ? text : raw;
  }
  const before = JSON.stringify(parsed);
  const projected = walk(parsed, path, hint);
  const after = JSON.stringify(projected);
  // Ничего не найдено — не переформатируем исходную JSON-строку.
  return after === before ? raw : after;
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
  const hintFor = (
    key: string,
    parentPath: Array<string | number>,
    inherited?: FieldHint,
  ): FieldHint | undefined => {
    const fullPath = dotted
      ? [...parentPath, key].filter((x) => typeof x === "string").join(".")
      : key;
    const cls = fieldClassFor(key, policy.config, fullPath);
    if (!cls) return inherited;
    return {
      name: key,
      cls,
      kind: cls === "secret" ? "secret:field" : `field:${normalizeFieldName(key)}`,
    };
  };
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
      // image_url-часть уже разрешена политикой (иначе её вырезал guard):
      // data URL/URL — бинарный канал, DLP-проекция base64 портит картинку.
      if (obj.type === "image_url" && isRecord(obj.image_url)) return v;
      const out: Record<string, unknown> = {};
      const fnCall = isFunctionToolCall(obj);
      for (const [k, val] of Object.entries(obj)) {
        const nextHint = hintFor(k, path, hint);
        if (fnCall && k === "function" && isRecord(val)) {
          // `arguments` — JSON-строка: проект по значениям, не по экранированному тексту.
          const fnOut: Record<string, unknown> = {};
          for (const [fk, fv] of Object.entries(val)) {
            const fnHint = hintFor(fk, [...path, k], nextHint);
            fnOut[fk] =
              fk === "arguments" && typeof fv === "string"
                ? projectJsonArguments(fv, [...path, k, fk], fnHint, walk)
                : walk(fv, [...path, k, fk], fnHint);
          }
          out[k] = fnOut;
          continue;
        }
        out[k] = walk(val, [...path, k], nextHint);
      }
      return out;
    }
    return v;
  };
  return { messages: walk(value, []) as T, changed, audited, stats, tokens };
}
