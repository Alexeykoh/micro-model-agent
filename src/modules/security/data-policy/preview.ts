/**
 * Предпросмотр DLP-фильтрации одного промпта (перед отправкой в модель).
 *
 * Ничего не мутирует и не пишет в журнал хода: собственная эфемерная карта
 * токенов, без `EgressGuard`/диагностики. Источник решений — тот же
 * `projectText` + `actionForClass`; `block` в предпросмотре не бросает
 * исключение, а помечает отправку как заблокированную (оригинал никуда не
 * уходит — это только окно разбора).
 */
import { actionForClass, enabledClasses, thresholdFor } from "./policy-actions";
import type { PolicyContext } from "./context";
import { projectText, visibleReplacement, type ProjectPolicy } from "./project";
import { TokenMap } from "./tokens";
import {
  DATA_CLASSES,
  type DataClass,
  type DataPolicyConfig,
  type EgressTarget,
  type PolicyAction,
} from "./types";

/** Кап позиционной детализации в ответе (как `MAX_HITS_PER_CALL` у guard). */
const MAX_PREVIEW_HITS = 64;
const BLOCKED_MARK = "[BLOCKED]";

export interface PromptPreviewHit {
  dataClass: DataClass;
  kind: string;
  start: number;
  end: number;
  confidence: number;
  action: PolicyAction;
  /** Безопасная метка замены (без token id). Для block — `[BLOCKED]`. */
  replacement: string;
  outText?: string;
  preview?: string;
}

export interface PromptPreviewClass {
  dataClass: DataClass;
  enabled: boolean;
  action: PolicyAction;
  threshold: number;
  count: number;
}

export interface PromptPreview {
  enabled: boolean;
  mode: "enforce" | "audit";
  failClosed: boolean;
  pseudonymize: boolean;
  pathMode: "prefix" | "full";
  target: EgressTarget;
  blocked: boolean;
  blockedClasses: DataClass[];
  changed: boolean;
  audited: boolean;
  total: number;
  stats: Partial<Record<DataClass, number>>;
  text: string;
  hits: PromptPreviewHit[];
  hitsTruncated: number;
  classes: PromptPreviewClass[];
}

function classPolicy(
  config: DataPolicyConfig,
  target: EgressTarget,
  counts: Partial<Record<DataClass, number>>,
  enabled: boolean,
): PromptPreviewClass[] {
  const on = enabled ? enabledClasses(config, target) : new Set<DataClass>();
  return DATA_CLASSES.map((dataClass) => ({
    dataClass,
    enabled: on.has(dataClass),
    action: enabled ? actionForClass(config, target, dataClass) : "allow",
    threshold: thresholdFor(config, dataClass),
    count: counts[dataClass] ?? 0,
  }));
}

function emptyPreview(
  text: string,
  config: DataPolicyConfig,
  target: EgressTarget,
): PromptPreview {
  return {
    enabled: config.enabled,
    mode: config.mode,
    failClosed: config.failClosed,
    pseudonymize: config.pseudonymize,
    pathMode: config.pathMode,
    target,
    blocked: false,
    blockedClasses: [],
    changed: false,
    audited: false,
    total: 0,
    stats: {},
    text,
    hits: [],
    hitsTruncated: 0,
    classes: classPolicy(config, target, {}, config.enabled),
  };
}

/**
 * Спроецировать промпт для выбранной цели без побочных эффектов.
 * `block`-классы считаются как `redact` (чтобы увидеть позиции и маски), но в
 * ответе получают `action: "block"` и маркер `[BLOCKED]` в тексте.
 */
export function previewPromptText(
  text: string,
  config: DataPolicyConfig,
  target: EgressTarget,
  ctx: PolicyContext,
): PromptPreview {
  if (!config.enabled || !text) return emptyPreview(text, config, target);

  const actions = new Map<DataClass, PolicyAction>();
  for (const cls of DATA_CLASSES) actions.set(cls, actionForClass(config, target, cls));
  const blocked = new Set(DATA_CLASSES.filter((cls) => actions.get(cls) === "block"));

  const projectionConfig: DataPolicyConfig = blocked.size
    ? {
        ...config,
        classActions: {
          ...config.classActions,
          ...Object.fromEntries([...blocked].map((cls) => [cls, "redact" as const])),
        },
      }
    : config;
  const policy: ProjectPolicy = {
    config: projectionConfig,
    target,
    ctx,
    map: new TokenMap(),
  };
  const projection = projectText(text, policy);

  const findings = new Map<string, { confidence: number }>();
  for (const f of projection.findings) {
    findings.set(`${f.dataClass}\0${f.kind}\0${f.start}`, { confidence: f.confidence });
  }

  const stats = projection.stats;
  const total = Object.values(stats).reduce((sum, n) => sum + (n ?? 0), 0);
  let blockedAny = false;
  const allHits: PromptPreviewHit[] = projection.redactions
    .map((red) => {
      const action = actions.get(red.dataClass) ?? "redact";
      const finding = findings.get(`${red.dataClass}\0${red.kind}\0${red.start}`);
      if (action === "block") blockedAny = true;
      const replacement =
        action === "block" ? BLOCKED_MARK : visibleReplacement(red.replacement);
      const outText =
        action === "block"
          ? BLOCKED_MARK
          : red.outText !== undefined
            ? visibleReplacement(red.outText)
            : undefined;
      return {
        dataClass: red.dataClass,
        kind: red.kind,
        start: red.start,
        end: red.end,
        confidence: finding?.confidence ?? 0,
        action,
        replacement,
        ...(outText ? { outText } : {}),
        ...(red.preview ? { preview: red.preview } : {}),
      };
    })
    .sort((a, b) => a.start - b.start || a.end - b.end);

  let out = "";
  let cursor = 0;
  for (const red of [...projection.redactions].sort((a, b) => a.start - b.start)) {
    if (red.start < cursor) continue;
    const action = actions.get(red.dataClass) ?? "redact";
    out += text.slice(cursor, red.start);
    if (action === "block") out += BLOCKED_MARK;
    else if (action === "audit") out += text.slice(red.start, red.end);
    else out += red.outText ?? visibleReplacement(red.replacement);
    cursor = red.end;
  }
  out += text.slice(cursor);

  const hits = allHits.slice(0, MAX_PREVIEW_HITS);
  return {
    enabled: true,
    mode: config.mode,
    failClosed: config.failClosed,
    pseudonymize: config.pseudonymize,
    pathMode: config.pathMode,
    target,
    blocked: blockedAny,
    blockedClasses: DATA_CLASSES.filter(
      (cls) => blocked.has(cls) && allHits.some((h) => h.action === "block" && h.dataClass === cls),
    ),
    changed: out !== text,
    audited: allHits.some((h) => h.action === "audit"),
    total,
    stats,
    text: out,
    hits,
    hitsTruncated: Math.max(0, allHits.length - hits.length),
    classes: classPolicy(config, target, stats, true),
  };
}
