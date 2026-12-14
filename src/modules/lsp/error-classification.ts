// Классификация ошибок LSP на достоверные, «unverified» и неблокирующие
// (unused/advisory). Одна реализация на оба гейта: pre-write и post-write
// (правило 6 AGENTS — отдельный шов).
import type { LspDiagnostic } from "./types";
import { importsExistingModule, moduleResolutionOutcome } from "./import-resolution";

/** Ошибки вида «модуль не найден» по alias-путям (@/, ~/, ./) на холодном индексе. */
const ALIAS_MODULE_NOT_FOUND_PATTERN =
  /Cannot find module ['"](?:@\/|~\/|\.\/|\.\.\/)[^'"]+['"] or its corresponding type declarations/;

/** Алиас-ошибки резолва не блокируют запись (INV-H4): индекс ещё холодный. */
export function isAliasModuleError(message: string): boolean {
  return ALIAS_MODULE_NOT_FOUND_PATTERN.test(message);
}

/**
 * Производные от неразрешённого алиаса диагностики (дефект B, спека 0.25.2):
 * потерянные типы импорта → implicit any / cannot find name. На холодном
 * индексе это следствие той же холодной индексации, а не ошибка черновика.
 */
const DERIVED_ALIAS_PATTERNS = [
  /implicitly has an 'any' type/i,
  /Cannot find name '/i,
];

/**
 * TS noUnusedLocals/noUnusedParameters: «объявлено, но не используется».
 * Это не ошибка типов, а промежуточное состояние при многошаговой правке
 * (импорт добавили первым edit, использование — вторым). Блокировать черновик
 * на нём нельзя, иначе серия правок никогда не собирается в валидный файл.
 */
const UNUSED_DIAGNOSTIC_CODES = new Set([6133, 6192, 6196, 6198]);
const UNUSED_MESSAGE_PATTERN =
  /(declared but (its value is )?never (read|used)|is declared but never used|All imports in import declaration are unused|is defined but never used|is assigned a value but never used)/i;

export function isUnusedDiagnostic(diagnostic: LspDiagnostic): boolean {
  if (diagnostic.code !== undefined) {
    const code = typeof diagnostic.code === "number" ? diagnostic.code : Number(diagnostic.code);
    if (UNUSED_DIAGNOSTIC_CODES.has(code)) return true;
  }
  return UNUSED_MESSAGE_PATTERN.test(diagnostic.message);
}

export interface ErrorClassification {
  hard: LspDiagnostic[];
  unverified: LspDiagnostic[];
  advisory: LspDiagnostic[];
  /** Алиас-ошибки, чья цель реально есть на диске: лаг индекса, не шум. */
  resolved: LspDiagnostic[];
  alias: LspDiagnostic[];
  derived: LspDiagnostic[];
  staleImport: LspDiagnostic[];
}

/**
 * INV-H4: alias-ошибки холодного индекса, каскад implicit any / cannot find
 * name и «модуль не найден», хотя файл лежит на диске, — следствие индексации,
 * а не дефекта текста. Долг lsp-alias-paths-unverified оплачен: цель алиаса
 * проверяется через tsconfig paths/baseUrl. Существующий файл → ложная
 * диагностика подавляется; явный paths-паттерн без файла → жёсткая ошибка.
 */
export function classifyErrors(
  errors: LspDiagnostic[],
  fullPath: string,
  projectRoot: string,
): ErrorClassification {
  const aliasCandidates = errors.filter((d) => isAliasModuleError(d.message));
  const outcome = new Map(
    aliasCandidates.map((d) => [d, moduleResolutionOutcome(d.message, fullPath, projectRoot)]),
  );
  const resolved = aliasCandidates.filter((d) => outcome.get(d) === "existing");
  const alias = aliasCandidates.filter((d) => outcome.get(d) === "unknown");
  const derived =
    aliasCandidates.length > 0
      ? errors.filter(
          (d) =>
            !aliasCandidates.includes(d) &&
            DERIVED_ALIAS_PATTERNS.some((p) => p.test(d.message)),
        )
      : [];
  const staleImport = errors.filter(
    (d) => !aliasCandidates.includes(d) && importsExistingModule(d.message, fullPath, projectRoot),
  );
  const unverified = [...new Set([...alias, ...derived, ...staleImport])];
  const advisory = errors.filter((d) => isUnusedDiagnostic(d) && !unverified.includes(d));
  // resolved/advisory не блокируют и не шумят как ошибки; aliasInvalid
  // (явный paths-паттерн без цели) остаётся в hard.
  const suppressed = new Set([...unverified, ...resolved, ...advisory]);
  const hard = errors.filter((d) => !suppressed.has(d));
  return { hard, unverified, advisory, resolved, alias, derived, staleImport };
}
