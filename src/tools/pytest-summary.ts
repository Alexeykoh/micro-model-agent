/** Разбор сводки pytest отдельным модулем: `bash-output.ts` у потолка 300 строк. */

export interface PytestSummary {
  passed: number;
  failed: number;
}

/**
 * Сводка `pytest -q`: "N passed[, M failed][, K warnings] in 1.2s".
 *
 * Отдельно от общих детекторов, потому что `-q` не печатает ни "pytest", ни
 * "collected", а warnings-блок — это "===== warnings summary =====": старые
 * guard'ы по "=====" и "pytest|collect" давали null на реальном зелёном прогоне.
 */
export function parsePytestSummary(output: string): PytestSummary | null {
  const summary = output.match(
    /^\s*(?:=+\s*)?([^\n]*\b\d+\s+(?:passed|failed|error)[^\n]*\bin\s+[\d.]+m?s)\s*$/im,
  );
  if (!summary) return null;
  const passed = /(\d+)\s+passed/i.exec(summary[1]);
  if (!passed) return null;
  const failed = /(\d+)\s+(?:failed|error)/i.exec(summary[1]);
  return { passed: +passed[1], failed: failed ? +failed[1] : 0 };
}
