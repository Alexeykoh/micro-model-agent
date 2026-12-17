// Валидация состава плана (6JCFQ9): перекрывающиеся шаги и ретроактивный
// план на уже существующих файлах. Чистые проверки без мутации состояния.
import { existsSync } from "fs";
import { resolve, sep } from "path";
import { t } from "../../i18n/index";
import { extractFileLikeTokens, stripUrls } from "../../core/hallucination/js-identifiers";
import { findExistingFile } from "./auditor";
import { parseCheck } from "./plan-checks";
import { toForwardSlash } from "../../tools/path-utils";
import type { PlanToolDeps } from "./plan-tool";
import type { StepEvidence } from "./planner";

/** Пониженные до manual: проверки требуют поведенческого доказательства. */
export function evidenceWithDowngraded(
  evidence: (StepEvidence | undefined)[],
  downgraded: number[] | undefined,
): (StepEvidence | undefined)[] {
  if (!downgraded?.length) return evidence;
  const set = new Set(downgraded);
  return evidence.map((e, i) => (set.has(i) ? "behavioral" : e));
}

/**
 * Снапшоты контента: `file-modified:` всегда; `file-exists:` — только если
 * файл уже существует на диске (ретроактивный план учитывается baseline'ом).
 */
export async function snapshotBaselines(
  deps: PlanToolDeps,
  checks: string[],
  kinds?: (string | undefined)[],
): Promise<(string | null | undefined)[]> {
  return Promise.all(
    checks.map(async (c, i) => {
      const parsed = parseCheck(c);
      if (!parsed) return undefined;
      if (parsed.kind === "file-modified") return deps.verifier.snapshotFile(parsed.target);
      if (parsed.kind === "file" && kinds?.[i] !== "delete") {
        const base = resolve(deps.baseDir);
        const full = resolve(deps.baseDir, parsed.target);
        const inside = full === base || full.toLowerCase().startsWith(`${base}${sep}`.toLowerCase());
        if (!inside) return undefined; // внешний конфиг A9 — просто existence-проверка
        const hash = await deps.verifier.snapshotFile(parsed.target);
        return hash ?? undefined;
      }
      return undefined;
    }),
  );
}

function normPath(p: string): string {
  return toForwardSlash(p).trim().toLowerCase().replace(/^\.\//, "");
}

function pathsOverlap(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);
}

/** Первая пара шагов, перекрывающихся по файлам или одинаковых по смыслу. */
export function findStepOverlap(
  steps: string[],
): { a: number; b: number; target: string } | null {
  const tokens = steps.map((s) => extractFileLikeTokens(stripUrls(s)).map(normPath));
  const normalized = steps.map((s) => s.trim().replace(/\s+/g, " ").toLowerCase());
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      for (const a of tokens[i]!) {
        const b = tokens[j]!.find((tok) => pathsOverlap(a, tok));
        if (b) return { a: i + 1, b: j + 1, target: a };
      }
      if (normalized[i] && normalized[i] === normalized[j]) {
        return { a: i + 1, b: j + 1, target: normalized[i]! };
      }
    }
  }
  return null;
}

/** Ошибка перекрытия шагов для create/re-plan или null. */
export function overlapError(steps: string[]): string | null {
  const dup = findStepOverlap(steps);
  if (!dup) return null;
  return t("plan.steps_overlap", {
    a: String(dup.a),
    b: String(dup.b),
    target: dup.target,
  });
}

/**
 * Предупреждение о ретроактивных шагах: `file-exists:` на уже существующем
 * файле получает baseline-снапшот и требует реального изменения до done.
 */
export function retroactiveFileWarning(
  baseDir: string,
  steps: string[],
  checks: (string | undefined)[],
  offset = 0,
): string | null {
  for (let i = 0; i < steps.length; i++) {
    const parsed = checks[i] ? parseCheck(checks[i]!) : null;
    if (parsed?.kind !== "file") continue;
    const exact = resolve(baseDir, parsed.target);
    const found =
      existsSync(exact) || findExistingFile(baseDir, parsed.target, { mode: "suffix" }) !== null;
    if (!found) continue;
    return t("plan.retroactive_file", {
      step: String(offset + i + 1),
      file: parsed.target,
    });
  }
  return null;
}
