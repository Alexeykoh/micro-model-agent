// Решение финального аудита о тестовом прогоне: когда гонять, когда скипать, что кэшировать.
//
// Контракт — docs/specs/2026-10-30-audit-test-run-budget-design.md. Полный прогон
// на чат-ходе без файловых мутаций — 90 с впустую; повторный прогон на неизменном
// дереве — тоже. Таймаут обязан быть `inconclusive`, а не «прошло».
import { errMsg } from "../../utils/error";
import {
  resolveTestProject,
  runTests,
  type TestProject,
  type TestRunCheck,
} from "./audit-runners";
import { getCachedTestRun, setCachedTestRun, testTreeFingerprint } from "./audit-test-cache";

/** Входные данные вызывающего: знает ли он про мутации хода. */
export interface ResolveTestRunOptions {
  /**
   * Были ли за текущий ход успешные файловые мутации. `false` — сломать тесты
   * нечем, прогон не нужен; `undefined` — вызывающий не знает, проверяем.
   */
  mutated?: boolean;
  /** Файлы задачи (абсолютные) — ограничивают выбор вложенного тест-проекта. */
  touchedFiles?: string[];
}

/** Результат «прогон не нужен»: виден в сводке/логе как `skipped: …`. */
function skippedRun(project: TestProject): TestRunCheck {
  return {
    checked: false,
    passed: false,
    status: "skipped",
    failed: 0,
    passedCount: 0,
    detail: "skipped: no file mutations this turn",
    command: project.command,
    durationMs: 0,
  };
}

/**
 * Человекочитаемая пометка прогона для `session.jsonl` (INV-15), или null если
 * прогон обычный: скип, inconclusive и кэш обязаны быть отличимы от «проверено».
 */
export function testRunNote(run: TestRunCheck | null): string | null {
  if (!run) return null;
  if (run.status === "skipped") return run.detail;
  if (run.status === "inconclusive") return `${run.detail} (${run.durationMs}ms)`;
  if (run.cached) return `cached: ${run.detail}`;
  return null;
}

/**
 * Резолвит тестовый прогон для финального аудита.
 *
 * @param baseDir корень проекта; @param opts мутации хода.
 * @returns прогон (реальный, кэш или скип) либо null — тестов в проекте нет/сбой инфры.
 */
export async function resolveTestRun(
  baseDir: string,
  opts: ResolveTestRunOptions = {},
): Promise<TestRunCheck | null> {
  const project = resolveTestProject(baseDir, opts.touchedFiles);
  if (!project) return null;
  if (opts.mutated === false) return skippedRun(project);

  const fingerprint = testTreeFingerprint(project.dir);
  if (fingerprint) {
    const cached = getCachedTestRun(project.dir, fingerprint);
    if (cached) return cached;
  }

  let run: TestRunCheck;
  try {
    run = await runTests(project.dir, { command: project.command });
  } catch (err) {
    // Сбой инфры не блокирует завершение, но «не прогнали» ≠ «проверено»:
    // `testNote` обязан сказать `inconclusive`, а не промолчать (INV-15).
    return {
      checked: false,
      passed: false,
      status: "inconclusive",
      failed: 0,
      passedCount: 0,
      detail: `inconclusive: test runner failed — ${errMsg(err)}`,
      command: project.command,
      durationMs: 0,
    };
  }
  if (fingerprint) setCachedTestRun(project.dir, fingerprint, run);
  return run;
}
