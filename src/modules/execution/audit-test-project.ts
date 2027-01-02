// Поиск тестового файла и ближайшего к нему корня проекта.
//
// Финальный аудит должен запускать раннер в каталоге проекта, а не в корне
// workspace: в монорепо тесты лежат в `backend/app/tests`, манифест — в
// `backend/`. Резолв от корня давал `bun test` для Python-проекта, «0 test
// files» и ложный failed (сессия GYM-RAT).
import { existsSync, readdirSync, readFileSync } from "fs";
import type { Dirent } from "fs";
import { homedir } from "os";
import { dirname, isAbsolute, join, parse, relative, resolve } from "path";

/** Каталоги, где тестовые файлы не ищем. */
export const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".mma",
  "dist",
  "build",
  "coverage",
  ".next",
  ".nuxt",
  "vendor",
]);

const TEST_EXT_RE = /\.(test|spec)\.[jt]sx?$/i;
const PY_TEST_RE = /^test_.*\.py$|^.*_test\.py$/i;

/**
 * Команда тестов по маркерам каталога, или null если это не проект.
 * Приоритет: package.json scripts.test → конфиги тест-фреймворков → Python-
 * маркеры (pyproject/pytest.ini/conftest.py/requirements.txt) → go.mod → Cargo.
 */
export function detectTestCommand(dir: string): string | null {
  const pkgPath = join(dir, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf-8"));
      const script = pkg?.scripts?.test;
      if (typeof script === "string" && script.trim()) return script.trim();
    } catch {
      /* битый package.json — идём дальше */
    }
  }
  for (const f of [
    "vitest.config.ts",
    "vitest.config.js",
    "vitest.config.mjs",
    "jest.config.js",
    "jest.config.ts",
    "jest.config.mjs",
    "jest.config.cjs",
    "bunfig.toml",
  ]) {
    if (existsSync(join(dir, f))) {
      if (f.startsWith("vitest")) return "bunx vitest run";
      if (f.startsWith("jest")) return "npx --no-install jest";
      if (f === "bunfig.toml") return "bun test";
    }
  }
  if (
    existsSync(join(dir, "pyproject.toml")) ||
    existsSync(join(dir, "pytest.ini")) ||
    existsSync(join(dir, "conftest.py")) ||
    existsSync(join(dir, "setup.cfg")) ||
    existsSync(join(dir, "tox.ini")) ||
    existsSync(join(dir, "requirements.txt"))
  ) {
    return "python -m pytest -q";
  }
  if (existsSync(join(dir, "go.mod"))) return "go test ./...";
  if (existsSync(join(dir, "Cargo.toml"))) return "cargo test";
  return null;
}

/** Найденный тестовый проект: каталог запуска и команда раннера. */
export interface TestProject {
  dir: string;
  command: string;
}

/** Рекурсивный поиск тестового файла с капом глубины и ранним выходом. */
export function findTestFile(dir: string, depth = 0): string | null {
  if (depth > 5) return null;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const e of entries) {
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      const found = findTestFile(full, depth + 1);
      if (found) return found;
    } else if (TEST_EXT_RE.test(e.name) || PY_TEST_RE.test(e.name)) {
      return full;
    }
  }
  return null;
}

function isContainerDir(dir: string): boolean {
  const root = resolve(dir);
  if (root.toLowerCase() === resolve(homedir()).toLowerCase()) return true;
  return root.toLowerCase() === resolve(parse(root).root).toLowerCase();
}

function isInside(file: string, dir: string): boolean {
  const rel = relative(resolve(dir), resolve(file));
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/**
 * Ближайший к найденному тесту корень проекта (ограничен baseDir).
 * Поднимается от каталога теста вверх, пока не найдёт манифест; иначе — baseDir.
 * `touchedFiles` (если дан) ограничивает выбор проекта файлами самой задачи:
 * вложенный чужой проект без пересечения с ними не запускается.
 */
export function resolveTestProject(baseDir: string, touchedFiles: string[] = []): TestProject | null {
  // Домашняя папка/корень диска — контейнеры, а не проект: рекурсивный поиск
  // тестов внутри подхватывает чужой репозиторий (ses_my5wh79m: fallow из
  // вложенного проекта отклонил выполненную задачу Factorio).
  if (isContainerDir(baseDir)) return null;
  const testFile = findTestFile(baseDir);
  if (!testFile) return null;
  const root = resolve(baseDir);
  let dir = dirname(resolve(testFile));
  for (;;) {
    const command = detectTestCommand(dir);
    if (command) {
      if (touchedFiles.length > 0 && !touchedFiles.some((f) => isInside(f, dir))) return null;
      return { dir, command };
    }
    if (dir === root) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    const rel = relative(root, parent);
    if (rel.startsWith("..") || isAbsolute(rel)) break;
    dir = parent;
  }
  const fallback = detectTestCommand(root);
  // Корень без маркеров — не проект, а workspace-контейнер (E:\LLM): запуск
  // `bun test` там подбирает fixture-тесты чужих проектов (ses_mx75dslb).
  if (!fallback) return null;
  if (touchedFiles.length > 0 && !touchedFiles.some((f) => isInside(f, root))) return null;
  return { dir: root, command: fallback };
}
