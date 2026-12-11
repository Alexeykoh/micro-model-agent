/**
 * Результат `tools/call` MCP → исход тула харнесса.
 *
 * MCP возвращает ошибку инструмента **в теле успешного JSON-RPC ответа**:
 * `{isError: true, content: [...]}` (или нестандартное `error`). Раньше такой
 * ответ уходил модели как `success: true`, то есть отказ инструмента выглядел
 * как его успешный результат (INV-15). Текст ошибки собирается из `content`,
 * чтобы модель видела причину, а не голый флаг.
 *
 * Текст произвольного MCP-сервера — недоверенные данные (prompt injection):
 * при заданном `source` и успех, и ошибка оборачиваются в рамку
 * `wrapUntrusted`, которую понимают капы `clipUntrusted`.
 */
import { wrapUntrusted } from "../../tools/web-content";

/** Исход одного MCP-вызова в форме тула. */
export interface McpToolOutcome {
  success: boolean;
  output: string;
}

function textFromContent(content: unknown): string | null {
  if (!Array.isArray(content)) return null;
  const parts = content
    .map((part) => {
      if (part && typeof part === "object") {
        const rec = part as Record<string, unknown>;
        if (typeof rec.text === "string") return rec.text;
      }
      return null;
    })
    .filter((v): v is string => typeof v === "string");
  return parts.length > 0 ? parts.join("\n") : null;
}

function errorText(rec: Record<string, unknown>): string {
  const fromContent = textFromContent(rec.content);
  if (fromContent) return fromContent;
  const err = rec.error;
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && typeof (err as Record<string, unknown>).message === "string") {
    return (err as Record<string, unknown>).message as string;
  }
  return "MCP tool reported an error";
}

/** Оборачивает вывод в рамку недоверенного контента (source — `mcp:server/tool`). */
function framed(source: string | undefined, body: string): string {
  return source ? wrapUntrusted(source, body) : body;
}

/**
 * Преобразует сырой ответ MCP в `{success, output}`; ошибка инструмента — `false`.
 * `source` (например `mcp:github/search`) включает untrusted-рамку.
 */
export function mcpToolOutcome(result: unknown, source?: string): McpToolOutcome {
  if (result && typeof result === "object") {
    const rec = result as Record<string, unknown>;
    if (rec.isError === true || rec.error !== undefined) {
      return { success: false, output: framed(source, `MCP tool error: ${errorText(rec)}`) };
    }
  }
  const body = typeof result === "string" ? result : JSON.stringify(result, null, 2);
  return { success: true, output: framed(source, body) };
}
