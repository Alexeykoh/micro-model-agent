/** Тул поиска по содержимому (rg с fallback на grep -r). */
import { spawn, } from "child_process";
import { resolve } from "path";
import { t } from "../i18n/index";
import type { ToolContext, ToolDefinition, ToolResult } from "./types";
import { logBashCommand } from "../modules/security/audit-log";
import { MAX_PREVIEW_LINES } from "./preview";
import { searchWithJs } from "./grep-js";
import { filterGrepOutput } from "./grep-filter";

/** Потолок длины одной строки вывода: JSON-LD на страницах бывает >200k символов. */
export const MAX_PREVIEW_LINE_CHARS = 300;

/** Усекает каждую строку до MAX_PREVIEW_LINE_CHARS символов. */
export function truncateMatchLines(output: string): string {
  return output
    .split("\n")
    .map((line) =>
      line.length > MAX_PREVIEW_LINE_CHARS
        ? `${line.slice(0, MAX_PREVIEW_LINE_CHARS)}… [line truncated]`
        : line,
    )
    .join("\n");
}

/** Обрезает вывод до MAX_PREVIEW_LINES строк. */
function truncateLines(output: string): string {
  const lines = output.split("\n");
  if (lines.length <= MAX_PREVIEW_LINES) return output;
  return (
    lines.slice(0, MAX_PREVIEW_LINES).join("\n") +
    `\n... (${lines.length - MAX_PREVIEW_LINES} more lines)`
  );
}

/**
 * Поисковая команда асинхронно, с kill по таймауту. Exit code 1 (нет совпадений)
 * резолвится в пустую строку. Возврат: stdout поиска.
 */
export function runSearch(
  bin: string,
  args: string[],
  cwd: string,
  timeoutMs = 30000,
): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(bin, args, { cwd, windowsHide: true });
    let out = "";
    let err = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.stdout?.on("data", (d) => {
      out += d;
    });
    child.stderr?.on("data", (d) => {
      err += d;
    });
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (timedOut) {
        reject(new Error(`search timed out after ${timeoutMs}ms`));
      } else if (code === 1) {
        resolvePromise("");
      } else if (code === 0) {
        resolvePromise(out);
      } else {
        reject(Object.assign(new Error(err || `exit ${code}`), { status: code }));
      }
    });
  });
}

/**
 * Классифицирует ошибку внешнего поиска: результат или null (движок недоступен,
 * вызывающий пробует следующий / JS-фолбэк).
 *
 * `e.status === 1` (нет совпадений) сюда практически не долетает: `runSearch`
 * сам резолвит пустую строку на exit code 1. Ветку оставляем для вызывающих,
 * которые могут прийти с готовым процессным статусом.
 */
export function classifySearchError(e: unknown): ToolResult | null {
  const rec = e as { message?: unknown; status?: unknown; code?: unknown } | null | undefined;
  const msg = String(rec?.message ?? "");
  if (/timed out/.test(msg)) {
    return { success: false, output: t("error.grep_failed", { message: msg }) };
  }
  if (rec?.status === 1) return { success: true, output: t("file.no_matches") };
  if (rec?.code === "ENOENT") return null;
  // Шелл-ошибка шима (npm `.cmd`/`.ps1` под Bun идёт через cmd.exe): внешний
  // движок фактически недоступен — не роняем поиск, падаем на JS-движок.
  // `status` 255/9009 — cmd.exe «команда не найдена» через шим, независимо от
  // локали; текстовая проверка страхует англоязычные сборки/execFileSync.
  if (rec?.status === 255 || rec?.status === 9009) return null;
  if (/is not recognized|command not found/i.test(msg)) return null;
  return { success: false, output: t("error.grep_failed", { message: msg }) };
}

/**
 * Запускает один внешний движок. Возвращает null, если бинаря нет (ENOENT) —
 * тогда вызывающий пробует следующий.
 */
async function runExternalEngine(
  bin: "rg" | "grep",
  argv: string[],
  ctx: { baseDir: string; sessionId?: string },
): Promise<ToolResult | null> {
  logBashCommand(ctx.sessionId, `${bin} ${argv.join(" ")}`, false, "grep-tool");
  try {
    const output = await runSearch(bin, argv, ctx.baseDir);
    return {
      success: true,
      output: truncateLines(truncateMatchLines(output || t("file.no_matches"))),
    };
  } catch (e: unknown) {
    return classifySearchError(e);
  }
}

/**
 * Собирает argv внешних движков (rg/grep) с опциональным include.
 *
 * `-e` привязывает паттерн к флагу, `--` завершает опции: иначе паттерн,
 * начинающийся с `-`, разбирается как опция (`--pre=<cmd>` = исполнение
 * команды). Include тоже идёт значением флага и не может сместиться.
 */
export function buildSearchArgs(
  pattern: string,
  searchPath: string,
  include: string | undefined,
): { rgArgs: string[]; grepArgs: string[] } {
  // Массивы аргументов: шелл не трактует метасимволы regex как операторы.
  const rgArgs = ["-n", "--with-filename", "-e", pattern];
  const grepArgs = ["-rn", "-e", pattern];
  if (include) {
    rgArgs.push("-g", include);
    grepArgs.push("--include", include);
  }
  rgArgs.push("--", searchPath);
  grepArgs.push("--", searchPath);
  return { rgArgs, grepArgs };
}

/**
 * Паттерн, похожий на опцию, — всегда ошибка: `-e`/`--` уже защищают argv, но
 * отказ до запуска движка не даёт модели шанс «случайно» попробовать флаг.
 */
function leadingDashRejection(pattern: string): ToolResult | null {
  if (!pattern.startsWith("-")) return null;
  return {
    success: false,
    output: t("error.grep_failed", { message: "pattern must not start with '-'" }),
    errorMeta: {
      code: "grep_bad_pattern",
      retryable: true,
      hint: "escape or prefix the pattern; options are not accepted as patterns",
    },
  };
}

/** Встроенный JS-поиск как финальный фолбэк. */
function runJsEngine(
  ctx: ToolContext,
  pattern: string,
  searchPath: string,
  include: string | undefined,
): ToolResult {
  try {
    const output = searchWithJs(pattern, searchPath, ctx.baseDir, {
      include,
      maxFiles: ctx.config?.indexer?.maxFiles,
    });
    return {
      success: true,
      output: truncateLines(truncateMatchLines(output || t("file.no_matches"))),
    };
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : String(e);
    return { success: false, output: t("error.grep_failed", { message }) };
  }
}

/** Оркестрация движков: rg → grep → встроенный JS (или принудительно один). */
async function runGrepEngines(
  ctx: ToolContext,
  pattern: string,
  searchPath: string,
  include: string | undefined,
  engine: "auto" | "rg" | "grep" | "js",
): Promise<ToolResult> {
  const rejected = leadingDashRejection(pattern);
  if (rejected) return rejected;
  const { rgArgs, grepArgs } = buildSearchArgs(pattern, searchPath, include);
  const engines = new Set(engine === "auto" ? ["rg", "grep", "js"] : [engine]);
  if (engines.has("rg")) {
    const r = await runExternalEngine("rg", rgArgs, ctx);
    if (r) return r;
  }
  if (engines.has("grep")) {
    const r = await runExternalEngine("grep", grepArgs, ctx);
    if (r) return r;
  }
  if (engines.has("js")) return runJsEngine(ctx, pattern, searchPath, include);
  // Движок задан явно и недоступен — actionable-ошибка вместо ENOENT.
  return {
    success: false,
    output: t("error.grep_no_engine", { engine }),
    errorMeta: { code: "grep_no_engine", retryable: true, hint: "set tools.grepEngine=auto or js" },
  };
}

/** Ищет по содержимому через regex (rg → grep → zero-dep JS); кешируемый. */
export const grepTool: ToolDefinition = {
  name: "grep",
  security: { caps: [{ fs: "read" }], pathArgs: ["path"] },
  icon: "🔍",
  description: `Search file contents using a regular expression. Shows up to ${MAX_PREVIEW_LINES} matching lines by default. Uses ripgrep (rg) or grep when available, otherwise a built-in JS walker (no external binary needed).`,
  tags: ["file", "code", "research"],
  cacheable: true,
  parallelizable: true,
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regex pattern to search" },
      include: {
        type: "string",
        description: "File pattern to filter (e.g. *.ts)",
      },
      path: {
        type: "string",
        description: "Directory to search (defaults to baseDir)",
      },
    },
    required: ["pattern"],
  },
  handler: async (ctx, args) => {
    const pattern = String(args.pattern);
    const searchPath = args.path ? resolve(ctx.baseDir, String(args.path)) : ctx.baseDir;
    const engine = ctx.config?.tools?.grepEngine ?? "auto";
    const result = await runGrepEngines(
      ctx,
      pattern,
      searchPath,
      args.include ? String(args.include) : undefined,
      engine,
    );
    if (!result.success) return result;
    // Выдача любого движка фильтруется по scope/denied/protected: поиск без
    // `path` идёт от baseDir и иначе раскрывает чужие файлы субагенту.
    return { ...result, output: filterGrepOutput(result.output ?? "", ctx).output };
  },
};
