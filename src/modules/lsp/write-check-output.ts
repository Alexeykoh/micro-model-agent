// Форматирование результата post-write LSP-проверки в tool output.
// Вынесено из `write-check.ts` (правило 6 AGENTS: файл на потолке строк).
import type { ToolResult } from "../../tools/types";
import { t } from "../../i18n/index";
import type { CheckResult } from "./client";
import { classifyErrors } from "./error-classification";
import { formatOneFileDiagnostics } from "./check-report";
import { isErrorDiagnostic, isWarningDiagnostic } from "./types";

/**
 * Дописать диагностики в вывод тула. Достоверные ошибки идут как `[LSP errors]`,
 * alias/index-lag и provisional — как unverified, unused — как advisory;
 * неблокирующие alias-ошибки существующих файлов подавлены классификатором.
 */
export function appendDiagnostics(
  result: ToolResult,
  check: CheckResult,
  fullPath: string,
  projectRoot: string,
): void {
  const classified = classifyErrors(
    check.diagnostics.filter(isErrorDiagnostic),
    fullPath,
    projectRoot,
  );
  const warnings = check.diagnostics.filter(isWarningDiagnostic);
  // Versionless-пуш не гарантирует полноту набора (issue #983): его ошибки
  // не выдаём за достоверные, только за unverified.
  const provisional = check.unverified === true;
  const hard = provisional ? [] : classified.hard;
  const unverified = provisional
    ? [...new Set([...classified.unverified, ...classified.hard])]
    : classified.unverified;
  if (hard.length > 0) {
    result.output += `\n\n[LSP errors]:\n${formatOneFileDiagnostics(hard, fullPath)}`;
  }
  if (unverified.length > 0) {
    result.output +=
      `\n\n[LSP errors: ${unverified.length} unverified — alias/index lag or provisional push]:\n` +
      formatOneFileDiagnostics(unverified, fullPath);
  }
  if (classified.advisory.length > 0) {
    result.output += `\n\n[LSP advisory]:\n${formatOneFileDiagnostics(classified.advisory, fullPath)}`;
  }
  if (warnings.length > 0) {
    result.output += `\n\n[LSP warnings]:\n${formatOneFileDiagnostics(warnings, fullPath)}`;
  }
  if (check.inconclusive && hard.length === 0 && unverified.length === 0 && warnings.length === 0) {
    result.output += t("lsp.check_inconclusive");
  }
  // Пустой provisional-ответ (ранний синтаксический пуш до семантики) нельзя
  // показывать как «чисто»: absence of errors не подтверждено.
  if (
    provisional &&
    hard.length === 0 &&
    unverified.length === 0 &&
    warnings.length === 0 &&
    classified.advisory.length === 0
  ) {
    result.output += t("lsp.check_provisional");
  }
}
