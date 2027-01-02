// Раннеры финального аудита: поиск тестов, прогон тестов, поиск корня typecheck.
import { existsSync } from "fs";
import { dirname, join, resolve } from "path";
import { detectTestCommand } from "./audit-test-project";
import { detectTestResults } from "../../tools/bash";
import { processRegistry } from "../processes";
import { resolveTscCommand } from "../lsp/project-root";
import { AUDIT_TEST_RUN_BUDGET_MS, AUDIT_TYPECHECK_BUDGET_MS } from "../../config/timeouts";

export {
  SKIP_DIRS,
  detectTestCommand,
  findTestFile,
  resolveTestProject,
  type TestProject,
} from "./audit-test-project";

/**
 * Резолвит тестовую команду проекта из манифеста: финальный аудит реально
 * гоняет раннер проекта, а не всегда `bun test` (Python/Go-проект или
 * vitest/jest-сетап под bun test упал бы или молча не дал сводки).
 *
 * Приоритет: package.json scripts.test → конфиги тест-фреймворков → Python-
 * маркеры (pyproject/pytest.ini/conftest.py) → go.mod → Cargo.toml → bun.
 */
export function resolveTestCommand(dir: string): string {
  return detectTestCommand(dir) ?? "bun test";
}

/** Результат тестового прогона: был ли прогон, прошёл ли, счётчики, детали, команда. */
export type TestRunStatus =
  /** Раннер отработал и все найденные тесты прошли. */
  | "passed"
  /** Раннер отработал, есть упавшие тесты. */
  | "failed"
  /** Прогон не доведён (таймаут, нет сводки) — вердикт «не знаем», не «прошло». */
  | "inconclusive"
  /** Прогон не запускался: сломать тесты было нечем (нет мутаций за ход). */
  | "skipped";

/** Итог прогона: статус, счётчики, причина и длительность. */
export interface TestRunCheck {
  /** Реальный тестовый прогон вообще выполнялся. */
  checked: boolean;
  /** Все найденные тесты прошли. `false` у failed/inconclusive/skipped. */
  passed: boolean;
  /** Честный статус: блокирует завершение только `failed`. */
  status: TestRunStatus;
  failed: number;
  passedCount: number;
  /** Короткий список упавших тестов (до 5) или сводка раннера. */
  detail: string;
  command: string;
  /** Сколько занял прогон, мс (0 у skipped/cached). */
  durationMs: number;
  /** Результат взят из кэша неизменного дерева — раннер не запускался. */
  cached?: boolean;
}

/** Вытаскивает имена упавших тестов из вывода раннера (стиль bun/vitest). */
function extractFailingNames(output: string, limit = 5): string[] {
  const names: string[] = [];
  for (const m of output.matchAll(/\(fail\)\s*([^\n]+)/g)) {
    const name = m[1].trim();
    if (name && !names.includes(name)) names.push(name);
    if (names.length >= limit) break;
  }
  return names;
}

/**
 * Прогоняет тесты проекта в пределах бюджета аудита и разбирает сводку раннера.
 *
 * Таймаут/отсутствие сводки — `inconclusive`, а не «прошло»: завершение на нём
 * не блокируется, но вердикт честный (спека 2026-10-30).
 *
 * @param baseDir корень проекта; @param opts.budgetMs переопределение бюджета (тесты).
 * @returns статус, счётчики, причина inconclusive и длительность.
 */
export async function runTests(
  baseDir: string,
  opts: { budgetMs?: number; command?: string } = {},
): Promise<TestRunCheck> {
  const started = Date.now();
  const budgetMs = opts.budgetMs ?? AUDIT_TEST_RUN_BUDGET_MS;
  const command = opts.command ?? resolveTestCommand(baseDir);
  const entry = processRegistry.start(command, baseDir);
  const exited = await processRegistry.waitForExit(entry.id, budgetMs);
  const output = entry.log.join("\n");
  const spawnError = entry.spawnError;
  processRegistry.remove(entry.id);
  const durationMs = Date.now() - started;
  const base = { checked: true, command, durationMs };

  if (!exited) {
    // Раннер не довершён: результат неизвестен, «прошло» утверждать нельзя.
    return {
      ...base,
      passed: false,
      status: "inconclusive",
      failed: 0,
      passedCount: 0,
      detail: `inconclusive: runner did not finish within ${Math.round(budgetMs / 1000)}s — result unknown, not a pass`,
    };
  }
  if (spawnError) {
    // Раннер вообще не стартовал — это не фейл тестов и не успех.
    return {
      ...base,
      passed: false,
      status: "inconclusive",
      failed: 0,
      passedCount: 0,
      detail: `inconclusive: runner failed to start (${spawnError.slice(0, 150)})`,
    };
  }

  const run = detectTestResults(output);
  if (!run) {
    // Нет узнаваемой сводки раннера. Ненулевой exit — прогон (или раннер) упал:
    // аудит его пропускать не должен; репортим "как минимум один фейл", т.к.
    // посчитать не можем. Exit 0 с неузнанным выводом — прогон не доказан.
    if (entry.exitCode === 0) {
      return {
        ...base,
        passed: false,
        status: "inconclusive",
        failed: 0,
        passedCount: 0,
        detail: `inconclusive: exit 0 without a recognized runner summary — ${output.slice(0, 200).trim()}`,
      };
    }
    // Ненулевой exit без сводки раннера — ошибка запуска/окружения (нет
    // зависимости, чужой проект, несовместимый флаг), а не доказанный провал
    // тестов. Блокировать завершение задачи можно только настоящей сводкой
    // `failed` (ses_my5wh79m: fallow env-ошибка ретракала готовый Factorio).
    return {
      ...base,
      passed: false,
      status: "inconclusive",
      failed: 0,
      passedCount: 0,
      detail: `inconclusive: runner exited ${entry.exitCode} without a recognized test summary — ${output.slice(0, 200).trim()}`,
    };
  }

  const names = extractFailingNames(output);
  return {
    ...base,
    passed: run.failed === 0,
    status: run.failed === 0 ? "passed" : "failed",
    failed: run.failed,
    passedCount: run.passed,
    detail: names.length
      ? names.join("; ")
      : run.summary || `${run.failed} failed / ${run.passed} passed`,
  };
}

/** Кап числа файлов в отпечатке дерева: больше — отпечаток не считаем (кэш off). */

/** Первая строка `error TS…` из вывода tsc, или null если нет/inconclusive. */
export function parseTypecheckErrors(output: string): string | null {
  const line = output.split("\n").find((l) => /error TS\d+/.test(l));
  return line ? line.trim().slice(0, 300) : null;
}

/**
 * Находит ближайший корень проекта с tsconfig.json.
 *
 * Агент часто создаёт проект во вложенной папке baseDir (напр. `bicycle-shop/`),
 * и tsconfig лежит в `baseDir/bicycle-shop/`; старый гейт `existsSync(baseDir/tsconfig.json)`
 * молча скипал финальный typecheck — аудит проходил при десятках tsc-ошибок
 * (было в обеих разобранных сессиях). Обходит каждого кандидата (baseDir плюс
 * резолвленные файлы шагов) вверх до ближайшего tsconfig.json, предпочитая
 * мельчайшее попадание (проект baseDir бьёт шальной tsconfig выше). Null, если
 * tsconfig недостижим. `existingFiles` — резолвленные абсолютные пути
 * (относительные токены резолвились бы от cwd процесса, не от baseDir).
 */
export function findTypecheckRoot(baseDir: string, existingFiles: string[] = []): string | null {
  const candidates: string[] = [baseDir, ...existingFiles];
  let best: { depth: number; root: string } | null = null;
  for (const start of candidates) {
    let dir = resolve(start);
    for (let depth = 0; depth <= 10; depth++) {
      if (existsSync(join(dir, "tsconfig.json"))) {
        if (!best || depth < best.depth) best = { depth, root: dir };
        break;
      }
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return best?.root ?? null;
}

/** Статус проектного typecheck: «ошибок нет» и «проверить не удалось» — разные исходы (INV-15). */
export interface TypecheckResult {
  status: "ok" | "error" | "inconclusive";
  /** Первая строка `error TS…` при `status: "error"`. */
  error?: string;
  /** Причина неопределённости: нет tsc / таймаут / сбой раннера. */
  reason?: string;
  durationMs: number;
}

/** Прогоняет `tsc --noEmit --skipLibCheck` (бюджет аудита) с честным статусом. */
export async function runTypecheck(baseDir: string): Promise<TypecheckResult> {
  const started = Date.now();
  const elapsed = (): number => Date.now() - started;
  // Локальный tsc напрямую: npx-обёртка добавляет секунды и без локального
  // пакета уходит в сеть. Нет tsc — проверка невозможна, не блокируем.
  const tsc = resolveTscCommand(baseDir);
  if (!tsc) {
    return { status: "inconclusive", reason: "tsc not found", durationMs: elapsed() };
  }
  const entry = processRegistry.start(`${tsc} --noEmit --skipLibCheck`, baseDir);
  const exited = await processRegistry.waitForExit(entry.id, AUDIT_TYPECHECK_BUDGET_MS);
  const output = entry.log.join("\n");
  processRegistry.remove(entry.id);
  if (!exited) {
    return {
      status: "inconclusive",
      reason: `tsc timeout after ${AUDIT_TYPECHECK_BUDGET_MS}ms`,
      durationMs: elapsed(),
    };
  }
  const error = parseTypecheckErrors(output);
  return error
    ? { status: "error", error, durationMs: elapsed() }
    : { status: "ok", durationMs: elapsed() };
}
