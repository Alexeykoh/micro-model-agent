// Структурная разница двух `HarnessView` (H18.3, спека
// docs/specs/2026-12-01-harness-inspect-design.md §5.2/§5.4).
//
// Чистая функция: только сравнение, без I/O. Секции, у которых хотя бы на
// одной стороне `coverage = "none"`, не сравниваются — они попадают в
// `unknown`, иначе `diff live ses_…` врал бы «memory удалена», хотя в логе её
// просто нет. `identical` считается по сравнимым полям.
import type { Coverage, HarnessBlock, HarnessTool, HarnessView } from "./types";

/** Версия схемы diff-отчёта (§5.4). */
export const HARNESS_DIFF_SCHEMA = "mma.harnessDiff/1" as const;

/** Одна сторона сравнения: только стабильные корреляторы источника. */
export interface HarnessDiffEndpoint {
  kind: "session" | "live";
  sessionId?: string;
  requestId?: string;
  ts: string;
}

/** Что произошло с полем. */
export type HarnessChangeKind = "added" | "removed" | "changed";

/** Одно изменение точечного пути. */
export interface HarnessDiffChange {
  path: string;
  kind: HarnessChangeKind;
  before?: unknown;
  after?: unknown;
}

/** Секция, которую нельзя сравнить: покрытие одной из сторон `none`. */
export interface HarnessDiffUnknown {
  path: string;
  a: Coverage;
  b: Coverage;
}

/** Отчёт `mma harness diff --json`. */
export interface HarnessDiff {
  schema: typeof HARNESS_DIFF_SCHEMA;
  a: HarnessDiffEndpoint;
  b: HarnessDiffEndpoint;
  identical: boolean;
  changes: HarnessDiffChange[];
  unknown: HarnessDiffUnknown[];
}

/** Сравниваемы ли секции: обе стороны вообще восстановили поле. */
function comparable(a: Coverage, b: Coverage): boolean {
  return a !== "none" && b !== "none";
}

function sameValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => sameValue(item, b[index]));
  }
  if (
    a !== null &&
    b !== null &&
    typeof a === "object" &&
    typeof b === "object" &&
    !Array.isArray(a) &&
    !Array.isArray(b)
  ) {
    const left = a as Record<string, unknown>;
    const right = b as Record<string, unknown>;
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]),
    );
  }
  return a === b;
}

function record(
  changes: HarnessDiffChange[],
  path: string,
  kind: HarnessChangeKind,
  before?: unknown,
  after?: unknown,
): void {
  changes.push({
    path,
    kind,
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
  });
}

/** Скаляр: `undefined` значит «поля нет», а не значение. */
function compareScalar(
  changes: HarnessDiffChange[],
  path: string,
  before: unknown,
  after: unknown,
): void {
  if (before === undefined && after === undefined) return;
  if (sameValue(before, after)) return;
  if (before === undefined) record(changes, path, "added", undefined, after);
  else if (after === undefined) record(changes, path, "removed", before, undefined);
  else record(changes, path, "changed", before, after);
}

function compareArray(
  changes: HarnessDiffChange[],
  path: string,
  before: readonly string[] | undefined,
  after: readonly string[] | undefined,
): void {
  compareScalar(changes, path, before, after);
}

function endpoint(view: HarnessView): HarnessDiffEndpoint {
  return {
    kind: view.source.kind,
    ...(view.source.sessionId !== undefined ? { sessionId: view.source.sessionId } : {}),
    ...(view.source.requestId !== undefined ? { requestId: view.source.requestId } : {}),
    ts: view.source.ts,
  };
}

function blockSummary(block: HarnessBlock): Record<string, unknown> {
  return { tokens: block.tokens, priority: block.priority };
}

function toolSummary(tool: HarnessTool): Record<string, unknown> {
  return {
    ...(tool.parametersSha256 !== undefined
      ? { parametersSha256: tool.parametersSha256 }
      : {}),
    ...(tool.parametersChars !== undefined ? { parametersChars: tool.parametersChars } : {}),
  };
}

function diffSystem(a: HarnessView, b: HarnessView, changes: HarnessDiffChange[]): void {
  compareScalar(changes, "system.sha256", a.system.sha256, b.system.sha256);
  compareScalar(changes, "system.chars", a.system.chars, b.system.chars);
  compareScalar(changes, "system.clipped", a.system.clipped, b.system.clipped);
  compareScalar(changes, "system.tokens", a.system.tokens, b.system.tokens);
  compareScalar(changes, "system.budget", a.system.budget, b.system.budget);
}

function diffBlocks(a: HarnessView, b: HarnessView, changes: HarnessDiffChange[]): void {
  const before = new Map((a.system.blocks ?? []).map((block) => [block.label, block]));
  const after = new Map((b.system.blocks ?? []).map((block) => [block.label, block]));

  for (const [label, block] of before) {
    const other = after.get(label);
    const path = `blocks.${label}`;
    if (!other) {
      record(changes, path, "removed", blockSummary(block), undefined);
      continue;
    }
    if (
      block.tokens !== other.tokens ||
      block.priority !== other.priority ||
      block.included !== other.included
    ) {
      record(
        changes,
        path,
        "changed",
        { ...blockSummary(block), included: block.included },
        { ...blockSummary(other), included: other.included },
      );
    }
  }
  for (const [label, block] of after) {
    if (before.has(label)) continue;
    record(changes, `blocks.${label}`, "added", undefined, blockSummary(block));
  }
}

/** Поля тула сравниваем, только если обе стороны их восстановили. */
function diffTool(
  name: string,
  a: HarnessTool,
  b: HarnessTool,
  changes: HarnessDiffChange[],
): void {
  const path = `tools.${name}`;
  for (const field of ["description", "descriptionClipped", "parametersSha256", "parametersChars"] as const) {
    const before = a[field];
    const after = b[field];
    if (before === undefined || after === undefined) continue;
    compareScalar(changes, `${path}.${field}`, before, after);
  }
}

function diffTools(a: HarnessView, b: HarnessView, changes: HarnessDiffChange[]): void {
  const before = new Map(a.tools.map((tool) => [tool.name, tool]));
  const after = new Map(b.tools.map((tool) => [tool.name, tool]));
  for (const [name, tool] of before) {
    const other = after.get(name);
    if (!other) record(changes, `tools.${name}`, "removed", toolSummary(tool), undefined);
    else diffTool(name, tool, other, changes);
  }
  for (const [name, tool] of after) {
    if (before.has(name)) continue;
    record(changes, `tools.${name}`, "added", undefined, toolSummary(tool));
  }
}

const PARAM_KEYS = [
  "model",
  "stream",
  "maxTokens",
  "temperature",
  "reasoning",
  "toolChoice",
] as const;

function diffParams(a: HarnessView, b: HarnessView, changes: HarnessDiffChange[]): void {
  for (const key of PARAM_KEYS) {
    compareScalar(changes, `params.${key}`, a.params?.[key], b.params?.[key]);
  }
}

function diffSkills(a: HarnessView, b: HarnessView, changes: HarnessDiffChange[]): void {
  compareScalar(changes, "skills.available", a.skills?.available, b.skills?.available);
  compareArray(changes, "skills.names", a.skills?.names ?? undefined, b.skills?.names ?? undefined);
}

function diffMemory(a: HarnessView, b: HarnessView, changes: HarnessDiffChange[]): void {
  compareScalar(changes, "memory.preferences", a.memory?.preferences, b.memory?.preferences);
  const before = a.memory?.files;
  const after = b.memory?.files;
  if (before === undefined && after === undefined) return;
  if (sameValue(before, after)) return;
  record(changes, "memory.files", before === undefined ? "added" : "removed", before, after);
}

const CONFIG_KEYS = ["provider", "model", "contextWindow", "promptProfile"] as const;

function diffConfig(a: HarnessView, b: HarnessView, changes: HarnessDiffChange[]): void {
  for (const key of CONFIG_KEYS) {
    compareScalar(changes, `config.${key}`, a.config?.[key], b.config?.[key]);
  }
  compareArray(changes, "config.defaultTags", a.config?.defaultTags, b.config?.defaultTags);
  compareArray(changes, "config.alwaysOn", a.config?.alwaysOn, b.config?.alwaysOn);
}

/**
 * Разница двух представлений харнесса.
 * @param a левая сторона (`before`).
 * @param b правая сторона (`after`).
 */
export function diffHarnessViews(a: HarnessView, b: HarnessView): HarnessDiff {
  const changes: HarnessDiffChange[] = [];
  const unknown: HarnessDiffUnknown[] = [];

  const gate = (path: string, ca: Coverage, cb: Coverage): boolean => {
    if (comparable(ca, cb)) return true;
    unknown.push({ path, a: ca, b: cb });
    return false;
  };

  if (gate("system", a.coverage.system, b.coverage.system)) diffSystem(a, b, changes);
  if (gate("blocks", a.coverage.blocks, b.coverage.blocks)) diffBlocks(a, b, changes);
  if (gate("tools", a.coverage.tools, b.coverage.tools)) diffTools(a, b, changes);

  if (a.params === undefined || b.params === undefined) {
    unknown.push({ path: "params", a: a.params === undefined ? "none" : "full", b: b.params === undefined ? "none" : "full" });
  } else {
    diffParams(a, b, changes);
  }

  if (gate("skills", a.coverage.skills, b.coverage.skills)) diffSkills(a, b, changes);
  if (gate("memory", a.coverage.memory, b.coverage.memory)) diffMemory(a, b, changes);
  if (gate("config", a.coverage.config, b.coverage.config)) diffConfig(a, b, changes);

  return {
    schema: HARNESS_DIFF_SCHEMA,
    a: endpoint(a),
    b: endpoint(b),
    identical: changes.length === 0,
    changes,
    unknown,
  };
}
