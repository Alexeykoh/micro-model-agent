// «Модуль не найден» ≠ дефект черновика: цель могла появиться на диске после
// старта сервера (watcher не прислал событие) или индекс ещё холодный. Если
// импортируемый модуль физически существует, pre-write гейт не блокирует запись
// (аналог INV-H4 для JS-alias, но для Python и относительных путей).
import { existsSync } from "fs";
import { dirname, join, resolve as resolvePath } from "path";
import { tsconfigPathCandidates } from "./tsconfig-paths";

/** Сообщения серверов о неразрешённом импорте (pyright/tsserver/mypy). */
const SPECIFIER_PATTERNS = [
  /Import ["']([^"']+)["'] could not be resolved/,
  /Cannot find module ["']([^"']+)["']/,
  /Cannot find implementation or library stub for module named ["']([^"']+)["']/,
];

const TS_SUFFIXES = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
];
const PY_SUFFIXES = [".py", ".pyi", "/__init__.py", "/__init__.pyi"];
const TS_FILE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;

/** Спецификатор модуля из сообщения сервера; null — это не ошибка резолва. */
export function moduleSpecifierOf(message: string): string | null {
  for (const pattern of SPECIFIER_PATTERNS) {
    const match = pattern.exec(message);
    if (match?.[1]) return match[1];
  }
  return null;
}

/** Итог проверки импорта по диску: есть файл / точно нет / нечем проверить. */
export type ImportResolution = "existing" | "missing" | "unknown";

/**
 * Диагностика «импорт не найден», хотя цель существует на диске: запись не
 * блокируется. Python: абсолютный путь от корня проекта, относительный — от
 * файла. TS: относительный путь + `compilerOptions.paths`/`baseUrl` из tsconfig.
 */
export function importsExistingModule(
  message: string,
  fromFile: string,
  projectRoot: string,
): boolean {
  return moduleResolutionOutcome(message, fromFile, projectRoot) === "existing";
}

/**
 * Классифицировать «модуль не найден»: файл существует (лаг индекса), файл
 * точно отсутствует по явному mapping (реальная ошибка) или проверить нечем.
 */
export function moduleResolutionOutcome(
  message: string,
  fromFile: string,
  projectRoot: string,
): ImportResolution {
  const specifier = moduleSpecifierOf(message);
  if (!specifier) return "unknown";
  if (!TS_FILE.test(fromFile)) {
    const candidates = pyCandidates(specifier, fromFile, projectRoot);
    return candidates.some((candidate) => existsSync(candidate)) ? "existing" : "missing";
  }
  const candidates = tsCandidates(specifier, fromFile, projectRoot);
  if (candidates.some((candidate) => existsSync(candidate))) return "existing";
  if (specifier.startsWith(".")) return "unknown";
  // Явный `paths`-паттерн без файла — реально битый алиас; без tsconfig
  // или без mapping (например Vite alias) судить нельзя.
  return tsconfigPathCandidates(specifier, fromFile, projectRoot).mapped ? "missing" : "unknown";
}

function tsRelativeCandidates(specifier: string, fromFile: string): string[] {
  if (!specifier.startsWith(".")) return [];
  const base = resolvePath(dirname(fromFile), specifier);
  return TS_SUFFIXES.map((suffix) => base + suffix);
}

function tsCandidates(specifier: string, fromFile: string, projectRoot: string): string[] {
  if (specifier.startsWith(".")) return tsRelativeCandidates(specifier, fromFile);
  return tsconfigPathCandidates(specifier, fromFile, projectRoot).candidates;
}


function pyCandidates(specifier: string, fromFile: string, projectRoot: string): string[] {
  const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
  let base: string;
  let rest: string;
  if (dots > 0) {
    base = dirname(fromFile);
    for (let i = 1; i < dots; i++) base = dirname(base);
    rest = specifier.slice(dots);
  } else {
    base = projectRoot;
    rest = specifier;
  }
  if (!rest) return [join(base, "__init__.py"), join(base, "__init__.pyi")];
  const rel = rest.replace(/\./g, "/");
  return PY_SUFFIXES.map((suffix) => join(base, rel + suffix));
}
