// Ограниченный поиск по workspace для вкладки Files (C-01): по имени/пути и по
// содержимому.
//
// Это НЕ индексатор: поиск не должен требовать тёплого индекса и не должен
// читать весь проект. Обход ограничен результатами, файлами, байтами и
// временем; при упоре в любой кап ответ помечается `truncated`.
//
// Совпадения по имени не требуют чтения файла (видны и большие, и бинарные
// файлы), но подчиняются тем же игнорам и защите путей. В ответе они идут
// первыми: запрос-имя не должен тонуть среди текстовых совпадений.
//
// Игноры и защита — те же примитивы, что у дерева/индексатора:
// `IGNORE_DIRS`/`IGNORE_FILE_NAMES`, `.gitignore`/`.mmaignore`, скрытые globs
// политики данных, `matchProtectedPath`. Симлинки не разворачиваются.
import { promises as fsPromises, readFileSync, type Dirent } from "node:fs";
import { join } from "node:path";
import { loadIgnoreMatcher, type IgnoreMatcher } from "../modules/indexer/gitignore";
import { isIgnoredDirName, isIgnoredFileName } from "../modules/indexer/walker";
import { matchAnyGlob } from "../modules/security/data-policy/path-policy";
import { matchProtectedPath } from "../modules/security/protected-paths";
import { decodeText } from "./text-decode";

/** Максимальная длина запроса (символов). */
export const MAX_SEARCH_QUERY = 200;
/** Максимум строк-совпадений в ответе. */
export const MAX_SEARCH_RESULTS = 50;
/** Максимум прочитанных файлов за один запрос. */
export const MAX_SEARCH_FILES = 5000;
/** Суммарный бюджет чтения за один запрос. */
export const MAX_SEARCH_BYTES = 32 * 1024 * 1024;
/** Файлы больше этого не читаются (как у `/api/file`). */
export const MAX_SEARCH_FILE_BYTES = 512 * 1024;
/** Мягкий дедлайн обхода: дальше отвечаем тем, что успели. */
export const MAX_SEARCH_MS = 2500;
/** Предел текста одной совпавшей строки в ответе. */
export const MAX_MATCH_TEXT = 200;
/** Сгенерированные артефакты: в поиске по содержимому только шумят. */
const GENERATED_FILE_SUFFIXES = [".tsbuildinfo"];

/**
 * Одно совпадение. `path` — совпадение по имени/пути (файл не читался);
 * `content` — совпадение в строке (1-based `line` + обрезанный `text`).
 */
export type SearchHit =
  { kind: "path"; path: string } | { kind: "content"; path: string; line: number; text: string };

/** Результат поиска: строки, признаки упора в кап и честный сигнал деградации. */
export interface SearchResult {
  results: SearchHit[];
  truncated: boolean;
  ms: number;
  scanned: number;
  /** Число отказов чтения ФС; `readErrorCode` — код первой ошибки без пути. */
  readErrors: number;
  readErrorCode?: string;
}

/** Внутренние капы; тесты могут сузить их, не раздувая workspace. */
export interface SearchOptions {
  maxResults?: number;
  maxFiles?: number;
  maxBytes?: number;
  maxMs?: number;
  /** Только совпадения по имени/пути — файлы не читаются (`@`-автодополнение). */
  namesOnly?: boolean;
}

interface WalkState {
  /** Совпадения по имени/пути — всегда перед `results` в ответе. */
  pathHits: SearchHit[];
  results: SearchHit[];
  scanned: number;
  bytes: number;
  truncated: boolean;
  readErrors: number; readErrorCode?: string;
  deadline: number;
  needle: string;
  maxResults: number;
  maxFiles: number;
  maxBytes: number;
  namesOnly: boolean;
}

/** Читает файл игноров из корня; fail-open (null — правила не применяются). */
function readIgnoreFile(path: string): string | null {
  try {
    return readFileSync(path, "utf-8");
  } catch {
    return null;
  }
}

/** Ищет `needle` (lowercase) по строкам уже декодированного текста. */
function collectHits(relPath: string, text: string, state: WalkState): void {
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].toLowerCase().includes(state.needle)) continue;
    state.results.push({
      kind: "content",
      path: relPath,
      line: i + 1,
      text: lines[i].trim().slice(0, MAX_MATCH_TEXT),
    });
    if (state.results.length >= state.maxResults) {
      state.truncated = true;
      return;
    }
  }
}

/** True, если бюджет времени исчерпан. */
function outOfTime(state: WalkState): boolean {
  return Date.now() > state.deadline;
}

/** Отказ чтения: исчезновение файла — гонка, всё остальное — деградация. */
function noteReadError(state: WalkState, err: unknown): void {
  const code = (err as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return;
  state.readErrors++;
  state.readErrorCode ??= code ?? "unknown";
}

/** Прочитанный файл: пропускает бинарные и слишком большие, копит байты. */
async function scanFile(fullPath: string, relPath: string, state: WalkState): Promise<boolean> {
  const info = await fsPromises.stat(fullPath);
  if (!info.isFile() || info.size > MAX_SEARCH_FILE_BYTES) return true;
  if (state.bytes + info.size > state.maxBytes) {
    state.truncated = true;
    return false;
  }
  const buf = await fsPromises.readFile(fullPath);
  state.bytes += buf.length;
  state.scanned++;
  const { text, binary } = decodeText(buf);
  if (!binary) collectHits(relPath, text, state);
  return state.results.length < state.maxResults;
}

/** Обходит каталог; возвращает false, когда пора остановиться. */
async function walkDir(
  base: string,
  dirAbs: string,
  relDir: string,
  matcher: IgnoreMatcher,
  hiddenGlobs: readonly string[],
  state: WalkState,
): Promise<boolean> {
  if (outOfTime(state) || state.scanned >= state.maxFiles) {
    state.truncated = true;
    return false;
  }
  let entries: Dirent[];
  try {
    entries = await fsPromises.readdir(dirAbs, { withFileTypes: true });
  } catch (err) {
    noteReadError(state, err);
    return true; // нечитаемый каталог — пропускаем, идём дальше
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (state.results.length >= state.maxResults || outOfTime(state)) {
      state.truncated = true;
      return false;
    }
    const fullPath = join(dirAbs, entry.name);
    const relChild = relDir ? `${relDir}/${entry.name}` : entry.name;
    // Симлинк/джанкшен может вести наружу или дать цикл — не идём.
    if (entry.isSymbolicLink() || !(entry.isDirectory() || entry.isFile())) continue;
    const isDir = entry.isDirectory();
    if (isDir ? isIgnoredDirName(entry.name) : isIgnoredFileName(entry.name)) continue;
    if (!isDir && GENERATED_FILE_SUFFIXES.some((s) => entry.name.endsWith(s))) continue;
    if (matcher.ignores(relChild, isDir)) continue;
    if (matchAnyGlob(relChild, hiddenGlobs)) continue;
    if (matchProtectedPath(base, fullPath)) continue;
    if (isDir) {
      if (!(await walkDir(base, fullPath, relChild, matcher, hiddenGlobs, state))) return false;
      continue;
    }
    // Имя проверяем до чтения: файл может быть бинарным или слишком большим.
    if (pathMatches(relChild, state.needle)) {
      state.pathHits.push({ kind: "path", path: relChild });
      if (state.pathHits.length >= state.maxResults) {
        state.truncated = true;
        return false;
      }
    }
    // Автодополнению `@` нужны только пути: не читаем содержимое.
    if (state.namesOnly) continue;
    if (state.scanned >= state.maxFiles) {
      state.truncated = true;
      return false;
    }
    try {
      if (!(await scanFile(fullPath, relChild, state))) return false;
    } catch (err) {
      // Нечитаемый/исчезнувший файл не отменяет остальные, но деградацию считаем.
      noteReadError(state, err);
    }
  }
  return true;
}

/** Нормализует сепараторы Windows в прямой слэш. */
function toPosix(p: string): string {
  return p.replace(/\\/g, "/");
}

/** Запрос в виде, в котором его сравниваем с posix-путём. */
function normalizeNeedle(query: string): string {
  return toPosix(query.trim()).replace(/^\.\//, "").toLowerCase();
}

/** True, если workspace-относительный путь содержит запрос (без учёта регистра). */
function pathMatches(relPath: string, needle: string): boolean {
  return relPath.toLowerCase().includes(needle);
}

/**
 * Ступень релевантности имени/пути для `@`-автодополнения: совпадение по префиксу
 * имени сильнее подстроки имени, а та сильнее подстроки пути (заголовок TODO §1.13
 * — самый подходящий файл не должен тонуть в алфавитном обходе). Меньше — выше.
 */
function relevanceTier(relPath: string, needle: string): number {
  const name = relPath.slice(relPath.lastIndexOf("/") + 1).toLowerCase();
  if (name.startsWith(needle)) return 1;
  if (name.includes(needle)) return 2;
  return 3;
}

/**
 * Порядок pathHits по релевантности: tier → кратчайший путь → имя → путь.
 * Внутри одинаково релевантных совпадений порядок совпадает с алфавитом обхода
 * (стабильный localeCompare), поэтому существующие ожидания не меняются.
 */
function byRelevance(needle: string): (a: SearchHit, b: SearchHit) => number {
  const pa = (h: SearchHit) => (h.kind === "path" ? h.path : "");
  return (a, b) => {
    const ra = relevanceTier(pa(a), needle);
    const rb = relevanceTier(pa(b), needle);
    if (ra !== rb) return ra - rb;
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    const na = pa(a).slice(pa(a).lastIndexOf("/") + 1);
    const nb = pa(b).slice(pa(b).lastIndexOf("/") + 1);
    return na.localeCompare(nb) || pa(a).localeCompare(pa(b));
  };
}

/**
 * Ищет подстроку (без учёта регистра) по имени/пути и по тексту файлов
 * workspace `base`. `hiddenGlobs` — активные `security.dataPolicy.apiHiddenGlobs`.
 */
export async function searchWorkspace(
  base: string,
  query: string,
  hiddenGlobs: readonly string[] = [],
  opts: SearchOptions = {},
): Promise<SearchResult> {
  const started = Date.now();
  const matcher = loadIgnoreMatcher(base, readIgnoreFile);
  const state: WalkState = {
    pathHits: [],
    results: [],
    scanned: 0,
    bytes: 0,
    truncated: false,
    readErrors: 0,
    deadline: started + (opts.maxMs ?? MAX_SEARCH_MS),
    needle: normalizeNeedle(query),
    maxResults: opts.maxResults ?? MAX_SEARCH_RESULTS,
    maxFiles: opts.maxFiles ?? MAX_SEARCH_FILES,
    maxBytes: opts.maxBytes ?? MAX_SEARCH_BYTES,
    namesOnly: opts.namesOnly === true,
  };
  try {
    await walkDir(base, base, "", matcher, hiddenGlobs, state);
  } catch (err) {
    // Сломанный листинг/неожиданный отказ обхода не должен выглядеть пустым успехом.
    noteReadError(state, err);
  }
  // Имена всегда первыми, но среди них — по релевантности запроса (не по алфавиту
  // обхода): `@`-автодополнение должно ставить самый вероятный файл наверх.
  const rankedPathHits = state.pathHits.slice().sort(byRelevance(state.needle));
  // Общий лимит делится между двумя видами совпадений.
  const merged = [...rankedPathHits, ...state.results];
  if (merged.length > state.maxResults) {
    merged.length = state.maxResults;
    state.truncated = true;
  }
  const results = merged.map((h): SearchHit =>
    h.kind === "path"
      ? { kind: "path", path: toPosix(h.path) }
      : { kind: "content", path: toPosix(h.path), line: h.line, text: h.text },
  );
  return {
    results, truncated: state.truncated, ms: Date.now() - started, scanned: state.scanned,
    readErrors: state.readErrors, ...(state.readErrorCode ? { readErrorCode: state.readErrorCode } : {}),
  };
}
