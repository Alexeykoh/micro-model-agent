/**
 * Pre-handler guard'ы аргументов тула (одна точка — ToolExecutor, INV-9).
 * 1) запрет записывать DLP-маску как значение (см. executor-dlp-mask.ts);
 * 2) запрет исполнять тул с неразрешённым плейсхолдером (`<PATH:hex>`,
 *    `‹PII›`, `[PATH]`): модель скопировала искажённый/чужой токен, и
 *    действие ушло бы в хендлер (в ses_my5wh79m delete_file/approve крутились
 *    вокруг `<PII:…>` и ждали пользователя дважды).
 */
import type { ToolCall, ToolDefinition, ToolResult } from "./types";
import { t } from "../i18n/index";
import { enforceNoDlpMaskInArgs } from "./executor-dlp-mask";

const LABELS = "PATH|FILE|SECRET|REDACTED|PII|HOST|ENV|DLP(?::[a-z-]+)?";
const PLACEHOLDER_RE = new RegExp(
  `(?:<\\s*(${LABELS})(?::[0-9a-f]*)?\\s*>|‹\\s*(${LABELS})(?::[0-9a-f]+)?\\s*›|\\[(${LABELS})\\])`,
  "i",
);

/** Метка первого неразрешённого плейсхолдера в строке, или null. */
export function findUnresolvedPlaceholder(text: string): string | null {
  const m = PLACEHOLDER_RE.exec(text);
  if (!m) return null;
  const label = (m[1] ?? m[2] ?? m[3] ?? "").toUpperCase().split(":")[0];
  return label ? `<${label}>` : null;
}

/** Рекурсивный поиск плейсхолдера в строковых значениях аргументов. */
function findInValue(value: unknown): string | null {
  if (typeof value === "string") return findUnresolvedPlaceholder(value);
  if (Array.isArray(value)) {
    for (const v of value) {
      const hit = findInValue(v);
      if (hit) return hit;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      const hit = findInValue(v);
      if (hit) return hit;
    }
  }
  return null;
}

/** Комбинированный preflight аргументов: DLP-маска в записи + unresolved placeholder. */
export function enforceArgGuards(tool: ToolDefinition, call: ToolCall): ToolResult | null {
  const maskBlock = enforceNoDlpMaskInArgs(tool, call);
  if (maskBlock) return maskBlock;
  const label = findInValue(call.arguments);
  if (!label) return null;
  return {
    success: false,
    output: t("exec.unresolved_placeholder", { tool: tool.name, label }),
    errorMeta: { code: "UNRESOLVED_PLACEHOLDER", retryable: false },
  };
}
