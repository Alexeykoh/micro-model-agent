/**
 * Перепроверка устаревшей карты `typecheckFailures` в финальном аудите без
 * плана. Карта хранит ошибки lint-on-write пофайлово и очищается только
 * повторной записью файла; ошибка `main.tsx` («нет App.tsx»), устранённая
 * созданием `App.tsx`/сборкой, иначе даёт ложный exit=1 при зелёном `tsc`.
 */
import { findTypecheckRoot, runTypecheck, type TypecheckResult } from "./audit-runners";
import type { FinalAuditResult } from "./final-audit";

export type StaleTypecheckRecheck =
  | { kind: "ok" }
  | { kind: "failed"; result: FinalAuditResult }
  | { kind: "inconclusive" };

/**
 * Реальный проектный `tsc` как источник правды. `ok` снимает ложный провал;
 * `error` возвращает фактическую ошибку; `inconclusive`/нет tsconfig — вызывающий
 * падает обратно на карту typecheckFailures (fail-safe).
 */
export async function recheckStaleTypecheck(
  baseDir: string,
  files: string[],
  runner?: (root: string) => Promise<TypecheckResult>,
): Promise<StaleTypecheckRecheck> {
  const root = findTypecheckRoot(baseDir);
  if (!root) return { kind: "inconclusive" };
  const run = runner ?? runTypecheck;
  let live: TypecheckResult;
  try {
    live = await run(root);
  } catch (e) {
    live = {
      status: "inconclusive",
      reason: `typecheck runner failed: ${e instanceof Error ? e.message : String(e)}`,
      durationMs: 0,
    };
  }
  if (live.status === "ok") return { kind: "ok" };
  if (live.status === "inconclusive") return { kind: "inconclusive" };
  return {
    kind: "failed",
    result: {
      passed: false,
      done: 0,
      total: 0,
      pendingSteps: files.map((f) => `${f}: typecheck failed`),
      missingFiles: [],
      summary: `project typecheck failed in ${files.length || 1} file(s)`,
      typecheck: live,
    },
  };
}
