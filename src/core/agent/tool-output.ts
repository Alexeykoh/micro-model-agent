/** Утилиты вывода тулов: лимиты, усечение, сводки ошибок. */
import { t } from "../../i18n/index";
import { clipUntrusted } from "../../tools/web-content";
import {
  TOOL_RESULT_MAX_TOKENS_RATIO,
  TOOL_RESULT_ABSOLUTE_MAX_CHARS,
  TOOL_ARGS_SUMMARY_MAX_CHARS,
  TOOL_ARG_VALUE_MAX_CHARS,
} from "./constants";

/**
 * Флор усечения: результат тула никогда не превращается в пустую строку.
 * Пустой вывод выглядит как «тул отработал вхолостую» — модель читает его как
 * отсутствие данных и уходит в повтор (§3.3 аудита).
 */
export const MIN_TOOL_RESULT_CHARS = 400;
/** Символов на токен (грубая конвенция оценки контекста). */
const CHARS_PER_TOKEN = 3.5;
/** Доля бюджета истории для тулов с `boundedOutput` (свой лимит вывода). */
const BOUNDED_TOOL_RESULT_RATIO = 2;

/**
 * Макс. число символов результата тула при заданном остатке бюджета и
 * признаке того, что тул сам ограничивает свой вывод.
 *
 * Единицы приведены к символам: бюджет приходит в токенах, а резать надо
 * символы (1 токен ≈ 3.5 символа). Раньше токены сравнивались с символами
 * напрямую, из-за чего лимит был втрое меньше реального.
 *
 * Тулы с `boundedOutput` (например, read_file с лимитом строк) режутся мягче
 * (`BOUNDED_TOOL_RESULT_RATIO`), но не «бесконечно»: `Number.MAX_SAFE_INTEGER`
 * отменял бюджет целиком, и результат мог не поместиться в окно.
 */
export function toolOutputCharLimit(
  remainingBudget: number,
  historyBudget: number,
  bounded: boolean,
): number {
  const remainingChars = Math.max(0, remainingBudget) * CHARS_PER_TOKEN;
  const ratio = bounded ? BOUNDED_TOOL_RESULT_RATIO : TOOL_RESULT_MAX_TOKENS_RATIO;
  const maxCharsByRatio = Math.floor(historyBudget * ratio * CHARS_PER_TOKEN);
  const limit = bounded
    ? Math.min(remainingChars, maxCharsByRatio)
    : Math.min(remainingChars, maxCharsByRatio, TOOL_RESULT_ABSOLUTE_MAX_CHARS);
  return Math.max(MIN_TOOL_RESULT_CHARS, Math.floor(limit));
}

/** Усечение вывода тула под бюджет с честной пометкой о потере. */
export function truncateToolOutput(
  output: string,
  budget: { history: number },
  currentTokens: number,
  bounded: boolean,
): string {
  const remainingBudget = Math.max(0, budget.history - currentTokens);
  const maxChars = toolOutputCharLimit(remainingBudget, budget.history, bounded);
  if (output.length <= maxChars) return output;
  const truncated = clipUntrusted(output, maxChars);
  const removedChars = output.length - maxChars;
  return `${truncated}\n\n${t("tool.truncated", { tokens: Math.ceil(removedChars / 2) })}`;
}

/**
 * Компактная сигнатура аргументов тула для <system-summary>.
 *
 * Длинные строковые значения (content/new_string/text/…) сворачиваются до
 * `…(N chars)`: их полный текст уже есть в assistant-сообщении с tool_calls
 * и в role:"tool" результате, поэтому дублировать тело в сводке не нужно.
 * Короткие скаляры (path/command/pattern/url) сохраняются как есть.
 * Реализация не привязана к конкретным тулам — правило общее для любых args.
 */
export function summarizeToolArgs(args: unknown): string {
  if (args === undefined || args === null) return "";
  if (typeof args !== "object") {
    const s = String(args);
    return s ? ` (${s.slice(0, TOOL_ARGS_SUMMARY_MAX_CHARS)})` : "";
  }

  const parts: string[] = [];
  for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
    let rendered: string;
    if (typeof value === "string") {
      rendered =
        value.length > TOOL_ARG_VALUE_MAX_CHARS
          ? `${key}:…(${value.length} chars)`
          : `${key}:${value}`;
    } else {
      let json: string;
      try {
        json = JSON.stringify(value);
      } catch {
        json = String(value);
      }
      rendered =
        json && json.length > TOOL_ARG_VALUE_MAX_CHARS ? `${key}:…` : `${key}:${json}`;
    }
    parts.push(rendered);
    if (parts.join(", ").length > TOOL_ARGS_SUMMARY_MAX_CHARS) break;
  }

  const s = parts.join(", ");
  if (!s) return "";
  if (s.length <= TOOL_ARGS_SUMMARY_MAX_CHARS) return ` (${s})`;
  return ` (${s.slice(0, TOOL_ARGS_SUMMARY_MAX_CHARS)}…(${s.length} chars total))`;
}

/**
 * Является ли путь исполняемым shell-скриптом (обёрткой). Обобщённо, без
 * привязки к языку проекта: используется, чтобы заметить попытку обойти
 * security-блокировку через свежесозданный скрипт.
 */
export function isExecutableScriptPath(filePath: string): boolean {
  return /\.[a-z0-9]+$/i.test(filePath) && /\.(bat|cmd|sh|bash|ps1|zsh|fish)$/i.test(filePath);
}

/**
 * Компактная пользовательская строка для упавшего тула.
 *
 * Полный `result.output` — это model-facing текст: хвост с Hint / recovery /
 * "Do NOT …" инструкциями. В чат он попадать не должен: пользователю нужна
 * суть ошибки (первая непустая строка), обрезанная по длине.
 */
export function compactToolError(output: unknown, max = 200): string {
  const text = String(output ?? "");
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    return trimmed.length > max ? `${trimmed.slice(0, max - 1)}…` : trimmed;
  }
  return "";
}

/**
 * Добавляет структурированную ошибку (`ToolResult.errorMeta`) к тексту,
 * который уходит модели в `role:"tool"`. Отдельное поле не рисуется в чате —
 * туда идёт `result.output` через `compactToolError`/`toolFailureSummary`.
 */
export function appendErrorMeta(
  output: string,
  meta: { code: string; retryable?: boolean; hint?: string } | undefined,
): string {
  if (!meta) return output;
  const retry = meta.retryable === undefined ? "" : ` retryable=${meta.retryable}`;
  const hint = meta.hint ? ` hint: ${meta.hint}` : "";
  return `${output}\n[error code=${meta.code}${retry}]${hint}`;
}

/** Сводка падения тула для чата: текст и серьёзность. */
export interface ToolFailureSummary {
  /** Короткая локализованная сводка для пользователя. */
  text: string;
  /** `warn` — мягкие гарды (security/protected paths), `error` — реальные сбои. */
  severity: "warn" | "error";
}

/**
 * Превращает model-facing падение тула в спокойную локализованную сводку.
 *
 * Отказы security/protected-path — мягкие гарды (агент должен спросить
 * пользователя), поэтому рисуются варнингом, а сырые маркеры
 * `[SECURITY BLOCKED]` / `[PROTECTED PATH]` в чат не попадают.
 */
export function toolFailureSummary(output: unknown, max = 200): ToolFailureSummary {
  const text = String(output ?? "");
  if (text.includes("[SECURITY BLOCKED]")) {
    return { text: t("tool.ui.security_blocked"), severity: "warn" };
  }
  if (text.includes("[PROTECTED PATH]")) {
    return { text: t("tool.ui.protected_path"), severity: "warn" };
  }
  return { text: compactToolError(text, max), severity: "error" };
}
