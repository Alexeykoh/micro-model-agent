// Резолв TypeScript alias-путей (`@/…`, `~/…`, прочие `compilerOptions.paths`
// и `baseUrl`) по tsconfig/jsconfig проекта. Нужен, чтобы pre/post-write LSP
// не выдавал ложные `Cannot find module` за холодный индекс и не прятал
// реально битый алиас в «unverified».
import { existsSync, readFileSync, statSync } from "fs";
import { dirname, isAbsolute, join, resolve } from "path";

export interface TsconfigPathContext {
  /** Варианты абсолютных базовых путей для спецификатора (без расширений). */
  candidates: string[];
  /** Спецификатор совпал с явным паттерном `paths` (значит ошибка реальна). */
  mapped: boolean;
}

interface ParsedTsconfig {
  baseDir: string;
  paths: Record<string, string[]>;
  baseUrl?: string;
  references: string[];
  extends: string[];
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  data: ParsedTsconfig[];
}

const cache = new Map<string, CacheEntry>();
const MAX_CONFIGS = 16;

/** Убрать комментарии и хвостовые запятые JSONC, не трогая строки. */
export function stripJsonc(text: string): string {
  let out = "";
  let inString = false;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inString) {
      out += ch;
      if (ch === "\\") {
        if (next !== undefined) out += next;
        i++;
      } else if (ch === quote) {
        inString = false;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = true;
      quote = ch;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      while (i < text.length && text[i] !== "\n") i++;
      out += "\n";
      continue;
    }
    if (ch === "/" && next === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, "$1");
}

function parseTsconfigFile(path: string): ParsedTsconfig | null {
  let raw: string;
  try {
    raw = readFileSync(path, "utf-8");
  } catch {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonc(raw));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const compiler = (obj.compilerOptions ?? {}) as Record<string, unknown>;
  const baseDir = dirname(path);
  const baseUrl = typeof compiler.baseUrl === "string" ? compiler.baseUrl : undefined;
  const paths: Record<string, string[]> = {};
  if (compiler.paths && typeof compiler.paths === "object") {
    for (const [key, value] of Object.entries(compiler.paths as Record<string, unknown>)) {
      if (!Array.isArray(value)) continue;
      const list = value.filter((v): v is string => typeof v === "string");
      if (list.length > 0) paths[key] = list;
    }
  }
  const references: string[] = [];
  if (Array.isArray(obj.references)) {
    for (const ref of obj.references) {
      if (ref && typeof ref === "object" && typeof (ref as { path?: unknown }).path === "string") {
        references.push((ref as { path: string }).path);
      }
    }
  }
  const extendsList: string[] = [];
  if (typeof obj.extends === "string") extendsList.push(obj.extends);
  else if (Array.isArray(obj.extends)) {
    for (const value of obj.extends) if (typeof value === "string") extendsList.push(value);
  }
  return { baseDir, paths, baseUrl, references, extends: extendsList };
}

/** Путь к extended-конфигу: относительный от файла или пакет из node_modules. */
function resolveExtendsPath(spec: string, baseDir: string): string | null {
  if (spec.startsWith(".") || isAbsolute(spec)) return resolve(baseDir, spec);
  let dir = baseDir;
  for (let i = 0; i < 16; i++) {
    const base = join(dir, "node_modules", spec);
    for (const candidate of [base, `${base}.json`, join(base, "tsconfig.json")]) {
      if (existsSync(candidate)) return candidate;
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function readConfig(path: string, seen: Set<string>, out: ParsedTsconfig[]): void {
  if (out.length >= MAX_CONFIGS) return;
  const full = isAbsolute(path) ? path : resolve(path);
  if (seen.has(full)) return;
  seen.add(full);
  let target = full;
  if (!existsSync(target) || (existsSync(target) && statSync(target).isDirectory())) {
    const withJson = target.endsWith(".json") ? target : `${target}.json`;
    if (existsSync(withJson)) target = withJson;
    else if (existsSync(join(target, "tsconfig.json"))) target = join(target, "tsconfig.json");
    else return;
  }
  const parsed = parseTsconfigFile(target);
  if (!parsed) return;
  out.push(parsed);
  for (const ext of parsed.extends) {
    const extPath = resolveExtendsPath(ext, parsed.baseDir);
    if (extPath) readConfig(extPath, seen, out);
  }
  for (const ref of parsed.references) {
    readConfig(resolve(parsed.baseDir, ref), seen, out);
  }
}

function loadChain(configPath: string): ParsedTsconfig[] {
  try {
    const st = statSync(configPath);
    const cached = cache.get(configPath);
    if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) return cached.data;
    const data: ParsedTsconfig[] = [];
    readConfig(configPath, new Set<string>(), data);
    cache.set(configPath, { mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  } catch {
    const data: ParsedTsconfig[] = [];
    readConfig(configPath, new Set<string>(), data);
    return data;
  }
}

function findConfigFile(fromFile: string, projectRoot: string): string | null {
  const root = resolve(projectRoot);
  let dir = dirname(resolve(fromFile));
  for (let i = 0; i < 24; i++) {
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const candidate = join(dir, name);
      if (existsSync(candidate)) return candidate;
    }
    if (dir === root) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  for (const name of ["tsconfig.json", "jsconfig.json"]) {
    const candidate = join(root, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function expandCandidate(base: string): string[] {
  return [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.cts`,
    `${base}.js`,
    `${base}.jsx`,
    `${base}.mjs`,
    `${base}.cjs`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
    join(base, "index.js"),
  ];
}

function resolveBaseDir(config: ParsedTsconfig): string {
  return config.baseUrl ? resolve(config.baseDir, config.baseUrl) : config.baseDir;
}

/** Сопоставить спецификатор с `paths` (exact или один `*`, длинный префикс раньше). */
function matchPaths(
  specifier: string,
  config: ParsedTsconfig,
): { targets: string[]; matched: boolean } {
  const entries = Object.entries(config.paths);
  const baseDir = resolveBaseDir(config);
  const exact = config.paths[specifier];
  if (exact) {
    return { targets: exact.map((t) => resolve(baseDir, t)), matched: true };
  }
  const wildcard = entries
    .filter(([key]) => key.includes("*"))
    .map(([key, targets]) => {
      const [prefix, suffix] = key.split("*") as [string, string];
      const match =
        specifier.startsWith(prefix) &&
        specifier.endsWith(suffix) &&
        specifier.length >= prefix.length + suffix.length;
      return { key, prefix, suffix, targets, match };
    })
    .filter((e) => e.match)
    .sort((a, b) => b.prefix.length - a.prefix.length);
  const best = wildcard[0];
  if (!best) return { targets: [], matched: false };
  const wildcardText = specifier.slice(best.prefix.length, specifier.length - best.suffix.length);
  return {
    targets: best.targets.map((t) => resolve(baseDir, t.replace("*", wildcardText))),
    matched: true,
  };
}

/**
 * Кандидаты для не-относительного спецификатора по ближайшему tsconfig
 * (включая project references). `mapped` — спецификатор явно покрыт `paths`.
 */
export function tsconfigPathCandidates(
  specifier: string,
  fromFile: string,
  projectRoot: string,
): TsconfigPathContext {
  if (specifier.startsWith(".") || specifier.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(specifier)) {
    return { candidates: [], mapped: false };
  }
  const configPath = findConfigFile(fromFile, projectRoot);
  if (!configPath) return { candidates: [], mapped: false };
  const chain = loadChain(configPath);
  const candidates: string[] = [];
  let mapped = false;
  for (const config of chain) {
    const match = matchPaths(specifier, config);
    if (match.matched) {
      mapped = true;
      for (const target of match.targets) candidates.push(...expandCandidate(target));
    }
    if (config.baseUrl) {
      const base = resolveBaseDir(config);
      for (const c of expandCandidate(resolve(base, specifier))) {
        if (existsSync(c)) candidates.push(c);
      }
    }
  }
  return { candidates: [...new Set(candidates)], mapped };
}
