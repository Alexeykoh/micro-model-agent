/**
 * Проекция текста/структуры в «безопасный» вид для конкретной цели (E1/E2):
 * классифицирует, выбирает маску/токен по классу и режиму, собирает результат.
 * Единственная точка редакции — второй путь запрещён (INV-D3/D7).
 */
import { classify, dedupe } from "./classify";
import type { PolicyContext } from "./context";
import type { DataClass, EgressTarget, EgressTokenRef, Finding } from "./types";
import type { DataPolicyConfig } from "./types";
import { enabledClasses, actionForClass, thresholdFor } from "./policy-actions";
import { isPolicyMask } from "./field-rules";
import { EgressBlockedError } from "./errors";
import { isTaggedFileContent, untagFileContent } from "./file-content";
import { secretPreview } from "./detectors/secrets";
import { pathEnd, pathHiddenByPolicy, relativeToBase } from "./path-projection";
import { cachedProjection, rememberProjection } from "./projection-cache";
import type { TokenMap } from "./tokens";

const MASK: Record<DataClass, string> = {
  path: "[PATH]",
  machine: "[HOST]",
  env: "[ENV]",
  secret: "[SECRET]",
  pii: "[PII]",
  "file-content": "[FILE]",
};

export { enabledClasses } from "./policy-actions";

/** Полевая подсказка для значения объекта (field-aware). */
export interface FieldHint {
  name: string;
  cls: "secret" | "pii";
  kind: string;
}

/** Метаданные проекции одного текста. */
export interface TextProjection {
  text: string;
  changed: boolean;
  /** Найдены значения, но действие `audit` — payload не менялся. */
  audited: boolean;
  stats: Partial<Record<DataClass, number>>;
  findings: Finding[];
  /** Псевдонимы находок — для дедупликации в журнале хода. */
  tokens: EgressTokenRef[];
  /** Позиции и метки замен — основа позиционной детализации (U21). */
  redactions: TextRedaction[];
}

/** Одна замена в тексте: диапазон + метка, без оригинала. */
export interface TextRedaction {
  dataClass: DataClass;
  kind: string;
  start: number;
  end: number;
  replacement: string;
  /** Видимый в выходящем тексте заменяющий фрагмент без token id. */
  outText?: string;
  preview?: string;
}

/** Нормализовать token id (`<PATH:hex>`) в короткую метку (`‹PATH›`). */
export function visibleReplacement(text: string): string {
  return text.replace(/<\s*([A-Za-z][A-Za-z-]*)\s*:[^>]*>/g, "‹$1›");
}

export interface ProjectPolicy {
  config: DataPolicyConfig;
  target: EgressTarget;
  ctx: PolicyContext;
  map: TokenMap;
}

/** Доп. фильтр для response-side/специальных поверхностей. */
export interface ProjectOptions {
  classFilter?: ReadonlySet<DataClass>;
  forceMask?: boolean;
  onlyHiddenPaths?: boolean;
  onlyKinds?: ReadonlySet<string>;
}

/**
 * Спроецировать одну строку (с кешем на карту токенов, `projection-cache.ts`).
 */
export function projectText(
  text: string,
  policy: ProjectPolicy,
  field?: FieldHint,
  opts?: ProjectOptions,
): TextProjection {
  if (!text || !policy.config.enabled) {
    return { text, changed: false, audited: false, stats: {}, findings: [], tokens: [], redactions: [] };
  }
  const extraKey = `${field ? `${field.cls}:${field.kind}` : ""}|${
    opts
      ? `${[...(opts.classFilter ?? [])].join(",")}|${opts.forceMask ? 1 : 0}|${
          opts.onlyHiddenPaths ? 1 : 0
        }|${[...(opts.onlyKinds ?? [])].join(",")}`
      : ""
  }`;
  const cached = cachedProjection(policy.map, policy, text, extraKey);
  if (cached) return cached;
  const result = computeProjection(text, policy, field, opts);
  rememberProjection(policy.map, policy, text, result, extraKey);
  return result;
}

/** Чистая проекция без кеша. */
function computeProjection(
  text: string,
  policy: ProjectPolicy,
  field?: FieldHint,
  opts?: ProjectOptions,
): TextProjection {
  const { config, target, ctx, map } = policy;
  // §4.8: содержимое из-block пути режется по пути, а не по PII-паттернам.
  // Доверенный (локальный) egress получает оригинал без служебного тега.
  if (isTaggedFileContent(text)) {
    if (target.trusted || !config.egress.fileContent) {
      return {
        text: untagFileContent(text),
        changed: true,
        audited: false,
        stats: {},
        findings: [],
        tokens: [],
        redactions: [],
      };
    }
    return {
      text: MASK["file-content"],
      changed: true,
      audited: false,
      stats: { "file-content": 1 },
      findings: [],
      tokens: [{ dataClass: "file-content", kind: "file-content", token: MASK["file-content"] }],
      redactions: [
        {
          dataClass: "file-content",
          kind: "file-content",
          start: 0,
          end: text.length,
          replacement: MASK["file-content"],
          outText: MASK["file-content"],
        },
      ],
    };
  }
  const classes = enabledClasses(config, target);
  if (opts?.classFilter) {
    for (const cls of [...classes]) if (!opts.classFilter.has(cls)) classes.delete(cls);
  }
  const fieldFindings: Finding[] = [];
  if (field && text.trim() && !isPolicyMask(text)) {
    fieldFindings.push({
      dataClass: field.cls === "secret" ? "secret" : "pii",
      kind: field.kind,
      start: 0,
      end: text.length,
      confidence: field.cls === "secret" ? 1 : 0.9,
      redact: true,
    });
  }
  let findings = dedupe([...classify(text, ctx, config), ...fieldFindings]).filter(
    (f) => classes.has(f.dataClass) && f.confidence >= thresholdFor(config, f.dataClass),
  );
  if (opts?.onlyHiddenPaths) {
    findings = findings.filter(
      (f) =>
        f.dataClass !== "path" ||
        pathHiddenByPolicy(text.slice(f.start, pathEnd(text, f.end)), config, target, ctx),
    );
  }
  if (opts?.onlyKinds) {
    findings = findings.filter((f) => opts.onlyKinds?.has(f.kind));
  }
  if (findings.length === 0) {
    return { text, changed: false, audited: false, stats: {}, findings, tokens: [], redactions: [] };
  }
  const actions = findings.map((f) => actionForClass(config, target, f.dataClass));
  const blockedClasses = [...new Set(findings.filter((_, i) => actions[i] === "block").map((f) => f.dataClass))];
  if (blockedClasses.length > 0) {
    throw new EgressBlockedError(`policy block: ${blockedClasses.join(", ")}`);
  }

  let out = "";
  let cursor = 0;
  let audited = false;
  const stats: Partial<Record<DataClass, number>> = {};
  const tokens: EgressTokenRef[] = [];
  const redactions: TextRedaction[] = [];
  for (let i = 0; i < findings.length; i++) {
    const f = findings[i];
    if (f.start < cursor) continue;
    const action = actions[i];
    if (action === "allow") continue;
    let end = f.end;
    const pseudonym = config.pseudonymize && !opts?.forceMask && f.dataClass !== "secret";
    let replacementText = "";
    let tokenRef = "";
    let redactionLabel = "";
    let outText = "";

    if (f.dataClass === "path") {
      // Классификатор отдаёт префикс корня; решение (hidden/full/relative)
      // принимается по целому пути, поэтому тянем его до границы.
      const fullEnd = pathEnd(text, f.end);
      const fullPath = text.slice(f.start, fullEnd);
      const hiddenPath = pathHiddenByPolicy(fullPath, config, target, ctx);
      end = fullEnd;
      if (action === "audit") {
        tokenRef = pseudonym && !hiddenPath ? "‹PATH›" : MASK.path;
        redactionLabel = tokenRef;
      } else {
        const relative =
          target.kind === "provider" &&
          !hiddenPath &&
          pseudonym &&
          config.pathMode === "prefix"
            ? relativeToBase(fullPath, ctx.baseDir)
            : null;
        if (relative !== null) {
          replacementText = relative === "." && text[end] === "." ? "" : relative;
          tokenRef = MASK.path;
          redactionLabel = "‹PATH›";
        } else {
          const fullPathToken =
            target.kind === "provider" ||
            hiddenPath ||
            config.pathMode === "full" ||
            !pseudonym;
          if (!fullPathToken) end = f.end;
          replacementText = pseudonym && !hiddenPath ? map.tokenFor(text.slice(f.start, end), "path") : MASK.path;
          tokenRef = replacementText;
          redactionLabel = pseudonym && !hiddenPath ? "‹PATH›" : MASK.path;
        }
      }
    } else if (action === "audit") {
      tokenRef = pseudonym ? `‹${f.dataClass.toUpperCase()}›` : MASK[f.dataClass];
      redactionLabel = tokenRef;
    } else {
      replacementText = pseudonym
        ? map.tokenFor(text.slice(f.start, end), f.dataClass)
        : MASK[f.dataClass];
      tokenRef = replacementText;
      redactionLabel = pseudonym ? `‹${f.dataClass.toUpperCase()}›` : MASK[f.dataClass];
    }

    const preview = f.dataClass === "secret" ? secretPreview(text.slice(f.start, end)) : undefined;
    if (action !== "audit" && replacementText) outText = visibleReplacement(replacementText);
    tokens.push({
      dataClass: f.dataClass,
      kind: f.kind,
      token: tokenRef,
      ...(preview ? { preview } : {}),
    });
    redactions.push({
      dataClass: f.dataClass,
      kind: f.kind,
      start: f.start,
      end,
      replacement: redactionLabel,
      ...(outText ? { outText } : {}),
      ...(preview ? { preview } : {}),
    });
    stats[f.dataClass] = (stats[f.dataClass] ?? 0) + 1;
    if (action === "audit") {
      audited = true;
      continue;
    }
    out += text.slice(cursor, f.start);
    out += replacementText;
    cursor = end;
  }
  out += text.slice(cursor);
  return { text: out, changed: out !== text, audited, stats, findings, tokens, redactions };
}


