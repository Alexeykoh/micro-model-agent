/**
 * Декларативные reasoning-возможности из OpenAI-compat `/models`
 * (models.dev v2: `supported`, `toggle`, `effort`, `default`, `budget`,
 * `compatibility.reasoning_field`). Вынесено из `openai-compat-models.ts`,
 * чтобы файл не перерастал потолок и парсер был проверяем отдельно.
 */
import type { ModelCapabilities } from "../config/types";

/** Поле ответа с рассуждением из `api.*.compatibility.reasoning_field`. */
function declaredResponseField(entry: Record<string, unknown>): string | undefined {
  const api = entry.api;
  if (!api || typeof api !== "object") return undefined;
  for (const value of Object.values(api as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const compat = (value as Record<string, unknown>).compatibility;
    if (!compat || typeof compat !== "object") continue;
    const raw = (compat as Record<string, unknown>).reasoning_field;
    if (typeof raw === "string" && raw.trim()) return raw.trim();
  }
  return undefined;
}

function declaredBudget(value: unknown): { min?: number; max?: number } | undefined {
  if (!value || typeof value !== "object") return undefined;
  const raw = value as Record<string, unknown>;
  const out: { min?: number; max?: number } = {};
  if (typeof raw.min === "number") out.min = raw.min;
  if (typeof raw.max === "number") out.max = raw.max;
  return out.min !== undefined || out.max !== undefined ? out : undefined;
}

/**
 * Читает `capabilities.reasoning` записи `/models`. Отсутствие объявления не
 * означает «reasoning нет» — просто поля не заполняются.
 */
export function declaredReasoningCapabilities(entry: Record<string, unknown>): ModelCapabilities {
  const out: ModelCapabilities = {};
  const caps = entry.capabilities;
  if (!caps || typeof caps !== "object" || Array.isArray(caps)) return out;
  const reasoning = (caps as Record<string, unknown>).reasoning;
  if (!reasoning || typeof reasoning !== "object") return out;
  const r = reasoning as Record<string, unknown>;

  if (r.supported === true) out.reasoningStrategy = "openai-effort";
  if (Array.isArray(r.effort)) {
    const levels = r.effort.filter((v): v is string => typeof v === "string");
    if (levels.length > 0) out.reasoningLevels = levels;
  }
  // Выключатель объявляется значением effort (`none`/`off`) или флагом
  // `toggle`. Если список effort есть, а выключателя в нём нет — его нет:
  // лениентный шлюз отвечает 200 даже на `none`, который игнорирует.
  const declaresOff =
    r.toggle === true ||
    (Array.isArray(r.effort) &&
      r.effort.some((v) => typeof v === "string" && /^(none|off)$/i.test(v)));
  if (declaresOff) out.reasoningOff = true;
  else if (Array.isArray(r.effort) && r.supported === true) out.reasoningOff = false;

  if (typeof r.default === "string" && r.default.trim()) out.reasoningDefault = r.default.trim();
  const budget = declaredBudget(r.budget);
  if (budget) out.reasoningBudget = budget;
  const field = declaredResponseField(entry);
  if (field) out.reasoningField = field;
  return out;
}
