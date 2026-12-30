/**
 * `EgressGuard` — конкретная реализация политики (спека §3.1). Одна точка
 * редактирования для обеих поверхностей: E1 (провайдер) и E2 (API). Fail-closed
 * (INV-D4): ошибка/неудача классификатора прерывает внешний вызов типизированной
 * ошибкой, если `failClosed`; иначе fail-open с записью.
 */
import type { PolicyContext } from "./context";
import type {
  DataPolicyConfig,
  DataClass,
  EgressGuard,
  EgressHit,
  EgressTarget,
  GuardDiagnostic,
} from "./types";
import { projectText, type ProjectPolicy } from "./project";
import { projectDeep, type HitLocator } from "./project-deep";
import { projectToolDefs, restoreToolNames } from "./project-tools";
import { rehydrate, TokenMap } from "./tokens";
import { EgressBlockedError } from "./errors";
import { projectResponseText } from "./response";

export { EgressBlockedError } from "./errors";

export interface CreateGuardOptions {
  config: DataPolicyConfig;
  target: EgressTarget;
  ctx: PolicyContext;
  /** Общая карта токенов сессии (шарится форками, INV-D11). */
  map?: TokenMap;
  /**
   * Живой источник карты для guard'а, переживающего смену сессии: фабрика
   * провайдеров кеширует обёртку по name|model, поэтому карту нельзя
   * привязывать к моменту сборки (INV-D11).
   */
  getMap?: () => TokenMap;
  onDiagnostic?: (d: GuardDiagnostic) => void;
}

/** image_url-часть сообщения: URL/data-URL может нести локальный путь/PII. */
function isImagePart(value: unknown): boolean {
  return !!value && typeof value === "object" && (value as { type?: unknown }).type === "image_url";
}

/** Роль сообщения по индексу — для локатора позиционных находок (U21). */
function messageRole(container: unknown, idx: number): string | undefined {
  if (!Array.isArray(container)) return undefined;
  const msg = container[idx];
  if (!msg || typeof msg !== "object") return undefined;
  const role = (msg as Record<string, unknown>).role;
  return typeof role === "string" ? role : undefined;
}

/** Кап позиционных находок на один вызов: журнал хода капнет их ещё раз. */
const MAX_HITS_PER_CALL = 64;

const IMAGE_OMITTED_NOTE =
  "[image omitted by DLP: external provider images disabled (security.dataPolicy.allowImagesToExternal=false)]";

/**
 * Вырезать image_url-части (E1, только для внешнего egress без явного
 * разрешения `allowImagesToExternal`). Вместо картинки оставляем видимую
 * пометку в тексте: иначе модель не знает, что вложение было, и начинает
 * искать картинку по диску вместо честного ответа/вопроса.
 */
function stripImageParts<T>(value: T): { value: T; removed: boolean } {
  let removed = false;
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) {
      const out: unknown[] = [];
      let localRemoved = false;
      for (const item of v) {
        if (isImagePart(item)) {
          removed = true;
          localRemoved = true;
          continue;
        }
        out.push(walk(item));
      }
      if (localRemoved) {
        out.push({ type: "text", text: IMAGE_OMITTED_NOTE });
      }
      return out;
    }
    if (v && typeof v === "object") {
      const src = v as Record<string, unknown>;
      const out: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(src)) out[k] = walk(val);
      return out;
    }
    return v;
  };
  return { value: walk(value) as T, removed };
}

/** Создать guard для заданной цели. */
export function createGuard(opts: CreateGuardOptions): EgressGuard<unknown, unknown> {
  const { config, target, ctx } = opts;
  const ownMap = opts.map ?? new TokenMap();
  /** Карта берётся на каждый вызов: активная сессия может измениться. */
  const currentMap = (): TokenMap => opts.getMap?.() ?? ownMap;
  const policyFor = (): ProjectPolicy => ({ config, target, ctx, map: currentMap() });

  const diag = (d: Omit<GuardDiagnostic, "module" | "target">): void => {
    opts.onDiagnostic?.({ module: "security.data-policy", target, ...d });
  };

  /** Искажённые моделью токены репортим один раз на значение, не на каждый вызов. */
  const unknownPlaceholders = new Set<string>();

  const sumStats = (
    acc: Partial<Record<DataClass, number>>,
    add: Partial<Record<DataClass, number>>,
  ): Partial<Record<DataClass, number>> => {
    for (const [k, n] of Object.entries(add)) {
      acc[k as DataClass] = (acc[k as DataClass] ?? 0) + (n ?? 0);
    }
    return acc;
  };

  const guard: EgressGuard<unknown, unknown> = {
    target,
    sanitizeChat(messages, tools) {
      if (!config.enabled) return { messages, tools, changed: false, stats: {} };
      try {
        const stats: Partial<Record<DataClass, number>> = {};
        const hits: EgressHit[] = [];
        const hitSink = (h: EgressHit): void => {
          if (hits.length < MAX_HITS_PER_CALL) hits.push(h);
        };
        // Внешнему провайдеру изображения уходят только по явному разрешению
        // (INV-D2): иначе URL/data-URL изображения — ещё один канал утечки.
        const stripped =
          !target.trusted && !config.allowImagesToExternal
            ? stripImageParts(messages)
            : { value: messages, removed: false };
        const policy = policyFor();
        const msgProj = projectDeep(stripped.value, policy, {
          sink: hitSink,
          locator: (path): HitLocator => {
            const idx =
              path[0] === "messages" && typeof path[1] === "number"
                ? path[1]
                : typeof path[0] === "number"
                  ? path[0]
                  : undefined;
            if (idx !== undefined) {
              const role = messageRole(stripped.value, idx);
              return {
                surface: "message",
                messageIdx: idx,
                ...(role ? { role } : {}),
              };
            }
            return { surface: "message" };
          },
        });
        sumStats(stats, msgProj.stats);
        const tokens = [...msgProj.tokens];
        let toolsOut = tools;
        let changed = msgProj.changed || stripped.removed;
        let audited = msgProj.audited;
        if (tools) {
          // Идентификаторы тулов неприкосновенны (INV-DLP-9): отдельная
          // проекция, а не слепой `projectDeep` по всей структуре (A11).
          const toolProj = projectToolDefs(tools, policy, hitSink);
          const repaired = restoreToolNames(tools, toolProj.tools);
          toolsOut = repaired.tools;
          sumStats(stats, toolProj.stats);
          tokens.push(...toolProj.tokens);
          changed = changed || toolProj.changed;
          audited = audited || toolProj.audited;
          // Защитный барьер: если имя всё же изменилось — оно уже восстановлено,
          // но факт обязан попасть в диагностику (не молча, INV-15).
          for (const issue of repaired.issues) {
            diag({
              operation: "sanitizeChat",
              kind: "tool-name-integrity",
              outcome: "passed",
              count: 1,
              cause: issue,
            });
          }
        }
        if (changed || audited) {
          diag({
            operation: "sanitizeChat",
            kind: "egress",
            outcome: changed ? "redacted" : "audited",
            count: Object.values(stats).reduce((a, b) => a + b, 0),
            stats,
            tokens,
            ...(hits.length ? { hits } : {}),
          });
        }
        return { messages: msgProj.messages, tools: toolsOut, changed, stats };
      } catch (e) {
        const cause = e instanceof Error ? e.message : String(e);
        if (e instanceof EgressBlockedError) {
          diag({ operation: "sanitizeChat", kind: "egress", outcome: "aborted", cause });
          throw e;
        }
        if (config.failClosed && config.mode !== "audit") {
          diag({ operation: "sanitizeChat", kind: "egress", outcome: "aborted", cause });
          throw new EgressBlockedError(cause);
        }
        diag({ operation: "sanitizeChat", kind: "egress", outcome: "passed", cause });
        return { messages, tools, changed: false, stats: {} };
      }
    },
    rehydrateArgs(rawArgs) {
      return rehydrate(rawArgs, currentMap(), {
        onUnknown: (token) => {
          // Метка без id: hex — не секрет, но и не повод светить его в логе.
          const label = token.replace(/:[0-9a-f]+>/i, ">");
          if (unknownPlaceholders.has(label)) return;
          unknownPlaceholders.add(label);
          diag({
            operation: "rehydrateArgs",
            kind: "placeholder-integrity",
            outcome: "passed",
            count: 1,
            cause: `unknown placeholder ${label} reached tool arguments — not substituted`,
          });
        },
      });
    },
    filterClient(payload) {
      if (!config.enabled) return payload;
      try {
        return projectDeep(payload, policyFor()).messages;
      } catch (e) {
        const cause = e instanceof Error ? e.message : String(e);
        if (e instanceof EgressBlockedError) {
          diag({ operation: "filterClient", kind: "egress", outcome: "aborted", cause });
          throw e;
        }
        if (config.failClosed && config.mode !== "audit") {
          diag({ operation: "filterClient", kind: "egress", outcome: "aborted", cause });
          throw new EgressBlockedError(cause);
        }
        diag({ operation: "filterClient", kind: "egress", outcome: "passed", cause });
        return payload;
      }
    },
    filterOutput(text) {
      if (!config.enabled || !config.responseScan || !text) return text;
      try {
        const projected = projectResponseText(text, policyFor());
        if (projected.changed || projected.audited) {
          diag({
            operation: "filterOutput",
            kind: "egress",
            outcome: projected.changed ? "redacted" : "audited",
            count: Object.values(projected.stats).reduce((a, b) => a + b, 0),
            stats: projected.stats,
            tokens: projected.tokens,
          });
        }
        return projected.text;
      } catch (e) {
        const cause = e instanceof Error ? e.message : String(e);
        if (e instanceof EgressBlockedError || (config.failClosed && config.mode !== "audit")) {
          diag({ operation: "filterOutput", kind: "egress", outcome: "aborted", cause });
          throw e instanceof EgressBlockedError ? e : new EgressBlockedError(cause);
        }
        diag({ operation: "filterOutput", kind: "egress", outcome: "passed", cause });
        return text;
      }
    },
    onDiagnostic: opts.onDiagnostic,
  };

  return guard;
}

/** Экспорт для тестов/утилит: проекция одной строки. */
export { projectText };
