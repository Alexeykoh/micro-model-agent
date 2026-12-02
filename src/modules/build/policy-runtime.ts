/**
 * Живое состояние managed-политики на границе запуска (BC3).
 *
 * Одна точка решения для трёх путей: тулы (`ToolExecutor`), смена модели/
 * провайдера и запись конфига. Локальные флаги (`--model`, `--allow-tool`,
 * `--no-dlp`) политику не ослабляют: проверка добавляет ограничения поверх
 * них, а не заменяется ими (INV-BC-7/11).
 */
import type { ManagedPolicyState } from "./policy";

let active: ManagedPolicyState | null = null;

/** Ставит состояние на границе запуска (boot/apply); `null` — политики нет. */
export function setActiveManagedPolicy(policy: ManagedPolicyState | null): void {
  active = policy;
}

/** Текущее состояние; `null` — signed-remote не привязан (дефолтный путь). */
export function getActiveManagedPolicy(): ManagedPolicyState | null {
  return active;
}

/** Тестовый сброс: дефолтный путь не должен зависеть от прошлого прогона. */
export function resetActiveManagedPolicy(): void {
  active = null;
}

/** Read-only: мутирующие тулы и запись конфига заблокированы. */
export function isManagedPolicyReadOnly(): boolean {
  return active?.mode === "read-only";
}

export type ToolPolicyBlock = "denied" | "not-allowed";

/** Решение по имени тула для данного состояния (чистая проверка). */
export function toolVerdictFor(
  policy: ManagedPolicyState | null,
  name: string,
): ToolPolicyBlock | null {
  if (policy?.mode !== "enforce") return null;
  if (policy.toolsDeny.includes(name)) return "denied";
  if (policy.toolsAllow && policy.toolsAllow.length > 0 && !policy.toolsAllow.includes(name)) {
    return "not-allowed";
  }
  return null;
}

/** Решение по имени тула из живого managed allow/deny (только enforce). */
export function managedToolVerdict(name: string): ToolPolicyBlock | null {
  return toolVerdictFor(active, name);
}

/** Разрешена ли модель managed-политикой (пустой allowlist — без ограничений). */
export function managedModelAllowed(model: string): boolean {
  if (active?.mode !== "enforce") return true;
  if (!active.modelsAllow || active.modelsAllow.length === 0) return true;
  return active.modelsAllow.includes(model);
}

/** Причина отказа смены модели или `null`, если модель разрешена. */
export function managedModelRejection(model: string): string | null {
  if (!model || managedModelAllowed(model)) return null;
  return active?.reason ?? "not-allowed";
}

/**
 * Блокировка записи конфига: read-only запрещает любую запись, enforce —
 * модель вне `models.allow`. Ключ передаётся каноническим именем.
 */
export function managedConfigWriteRejection(
  key: string,
  value: string,
): "read-only" | "model-not-allowed" | null {
  if (!active) return null;
  if (active.mode === "read-only") return "read-only";
  if (key === "model" && !managedModelAllowed(value)) return "model-not-allowed";
  return null;
}
