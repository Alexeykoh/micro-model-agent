/**
 * DLP §4.8 (`file-content`): если тул читал/писал путь под
 * `providerBlockGlobs`, результат помечается sentinel'ом. Egress-guard снимает
 * тег для локального провайдера и вырезает содержимое для внешнего/API — по
 * пути, независимо от PII-паттернов. Скоуп — объявленные `pathArgs` (D6), плюс
 * отдельно `bash` (см. `tagShellFileContent`) и MCP-тулы с path-схемой.
 *
 * Вынесено из `executor.ts` (правило 6: файл на потолке гейта).
 *
 * Плагин с `fs:read`, но без `pathArgs` не даёт знать, какой путь он прочитал:
 * его вывод помечается file-content целиком (fail-closed). Переменные и
 * подстановки в `bash` проверяются по токенам команды.
 */
import type { ToolContext, ToolCall, ToolResult } from "./types";
import type { RegisteredTool } from "./registry";
import {
  DEFAULT_DATA_POLICY,
  effectiveProviderBlockGlobs,
} from "../modules/security/data-policy/defaults";
import { tagFileContent } from "../modules/security/data-policy/file-content";
import { hiddenReason } from "../modules/security/data-policy/path-policy";
import { homedir } from "node:os";

/** Пометить результат, если объявленный path-аргумент попал под block-glob. */
export function tagBlockedFileContent(
  tool: RegisteredTool,
  call: ToolCall,
  result: ToolResult,
  ctx: ToolContext,
): ToolResult {
  if (!result.success || typeof result.output !== "string" || result.output.length === 0) {
    return result;
  }
  const pathArgs = tool.security?.pathArgs;
  const isMcp = tool.tags?.includes("mcp") === true;
  if ((!pathArgs || pathArgs.length === 0) && !isMcp) return result;
  const dp = ctx.config.security?.dataPolicy;
  if (dp?.enabled === false) return result;
  const globs = effectiveProviderBlockGlobs(dp ?? DEFAULT_DATA_POLICY);
  if (globs.length === 0) return result;
  for (const argName of pathArgs ?? []) {
    const raw = call.arguments[argName];
    const values = Array.isArray(raw) ? raw : [raw];
    for (const value of values) {
      if (typeof value !== "string" || value.trim() === "") continue;
      if (hiddenReason(value, ctx.baseDir, globs)) {
        return { ...result, output: tagFileContent(result.output) };
      }
    }
  }
  // MCP-тулы могут прятать путь во вложенных аргументах (`mcp_call.args.path`);
  // без рекурсивного обхода такой вызов обходил бы file-content-тег.
  if (isMcp) {
    for (const value of collectStringValues(call.arguments)) {
      if (value.trim() === "") continue;
      if (hiddenReason(value, ctx.baseDir, globs)) {
        return { ...result, output: tagFileContent(result.output) };
      }
    }
  }
  return result;
}

/** Все строковые значения аргументов (рекурсивно, с капом глубины). */
function collectStringValues(value: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > 8 || out.length > 500) return out;
  if (typeof value === "string") {
    out.push(value);
    return out;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectStringValues(item, depth + 1, out);
    return out;
  }
  if (value && typeof value === "object") {
    for (const item of Object.values(value as Record<string, unknown>)) {
      collectStringValues(item, depth + 1, out);
    }
  }
  return out;
}

/**
 * Плагин, объявивший чтение файлов, но не назвавший аргументы-пути, не даёт
 * движку проверить прочитанный путь. Тегировать весь его вывод — консервативно:
 * для локального провайдера метка снимается, для внешнего 내용 режется.
 */
export function tagUndeclaredPluginRead(
  tool: RegisteredTool,
  result: ToolResult,
  ctx: ToolContext,
): ToolResult {
  if (!result.success || typeof result.output !== "string" || result.output.length === 0) {
    return result;
  }
  if (!tool.tags?.some((tag) => tag.startsWith("plugin:"))) return result;
  if (tool.security?.pathArgs?.length) return result;
  const reads = (tool.security?.caps ?? []).some(
    (cap) => "fs" in cap && (cap.fs === "read" || cap.fs === "any"),
  );
  if (!reads) return result;
  const dp = ctx.config.security?.dataPolicy;
  if (dp?.enabled === false) return result;
  return { ...result, output: tagFileContent(result.output) };
}

/** Токены команды, похожие на путь: не флаги, есть `/`, `\` или `.`. */
function commandPathTokens(command: string): string[] {
  return command
    .split(/[\s"'`;|&<>()]+/)
    .map((token) => token.replace(/^[=@]+/, "").replace(/[=,]+$/, ""))
    .filter((token) => token.length > 1 && !token.startsWith("-") && /[\\/.]/.test(token));
}

/** Содержимое подстановок `$(...)` и backticks (включая вложенные, до 2 уровней). */
function substitutionBodies(command: string, depth = 0): string[] {
  if (depth > 2) return [];
  const out: string[] = [];
  const re = /\$\(([^()]*(?:\([^()]*\)[^()]*)*)\)|`([^`]*)`/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(command)) !== null) {
    const body = m[1] ?? m[2] ?? "";
    if (!body) continue;
    out.push(body);
    out.push(...substitutionBodies(body, depth + 1));
  }
  return out;
}

/** Раскрыть переменные окружения и `~` в токене (только для проверки пути). */
function expandToken(token: string): string[] {
  const out = new Set<string>([token]);
  const expanded = token.replace(
    /\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?|%([A-Za-z_][A-Za-z0-9_]*)%/g,
    (all, unix: string | undefined, win: string | undefined) =>
      process.env[unix ?? win ?? ""] ?? all,
  );
  out.add(expanded);
  if (token.startsWith("~")) out.add(`${homedir()}${token.slice(1)}`);
  return [...out];
}

/**
 * `bash` не объявляет `pathArgs`, но команда называет файлы. Если хоть один
 * токен (с раскрытыми `$VAR`/`%VAR%`/`~`) попадает под block-globs, весь вывод
 * помечается `file-content`: `cat secret/.env` уйдёт внешнему провайдеру как
 * `[FILE]`, а не текстом.
 *
 * Эвристика консервативная: командные подстановки (`$(…)`) не вычисляются —
 * это residual risk, а не гарантия.
 */
export function tagShellFileContent(
  tool: RegisteredTool,
  call: ToolCall,
  result: ToolResult,
  ctx: ToolContext,
): ToolResult {
  if (tool.name !== "bash") return result;
  if (!result.success || typeof result.output !== "string" || result.output.length === 0) {
    return result;
  }
  const dp = ctx.config.security?.dataPolicy;
  if (dp?.enabled === false) return result;
  const globs = effectiveProviderBlockGlobs(dp ?? DEFAULT_DATA_POLICY);
  if (globs.length === 0) return result;
  const command = call.arguments.command;
  if (typeof command !== "string" || command.trim() === "") return result;
  const tokens = [
    ...commandPathTokens(command),
    ...substitutionBodies(command).flatMap((body) => commandPathTokens(body)),
  ];
  for (const token of tokens) {
    for (const candidate of expandToken(token)) {
      if (hiddenReason(candidate, ctx.baseDir, globs)) {
        return { ...result, output: tagFileContent(result.output) };
      }
    }
  }
  return result;
}
