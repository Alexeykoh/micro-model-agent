// Классификация ошибок LSP на достоверные и «unverified». Одна реализация на
// оба гейта: pre-write и post-write (правило 6 AGENTS — отдельный шов).
import type { LspDiagnostic } from "./types";
import { importsExistingModule } from "./import-resolution";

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

export interface ErrorClassification {
  hard: LspDiagnostic[];
  unverified: LspDiagnostic[];
  alias: LspDiagnostic[];
  derived: LspDiagnostic[];
  staleImport: LspDiagnostic[];
}

/**
 * INV-H4: alias-ошибки на холодном индексе, каскад implicit any / cannot find
 * name и «модуль не найден», хотя файл лежит на диске, — следствие индексации,
 * а не дефекта текста. Раньше классификация жила только в pre-write, и
 * post-write выдавал те же ошибки модели как жёсткие `[LSP errors]`.
 */
export function classifyErrors(
  errors: LspDiagnostic[],
  fullPath: string,
  projectRoot: string,
): ErrorClassification {
  const alias = errors.filter((d) => isAliasModuleError(d.message));
  const derived =
    alias.length > 0
      ? errors.filter((d) => DERIVED_ALIAS_PATTERNS.some((p) => p.test(d.message)))
      : [];
  const staleImport = errors.filter((d) => importsExistingModule(d.message, fullPath, projectRoot));
  const unverified = [...new Set([...alias, ...derived, ...staleImport])];
  const hard = errors.filter((d) => !unverified.includes(d));
  return { hard, unverified, alias, derived, staleImport };
}
