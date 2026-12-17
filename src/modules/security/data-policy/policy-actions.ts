/**
 * Действия политики DLP: какие классы включены для цели, какое действие
 * (`allow|audit|redact|block`) и какой порог уверенности применять.
 * Один расчёт для E1/E2/outbound/response (INV-DLP-A1…A5).
 */
import { DATA_CLASSES, type CustomRule, type DataClass, type DataPolicyConfig, type EgressTarget, type PolicyAction } from "./types";

const ALL_CLASSES = new Set<string>(DATA_CLASSES);
const ACTIONS = new Set<string>(["allow", "audit", "redact", "block"]);

/** Классы, редактируемые для данной цели (secret — по флагу; INV-D4/D2). */
export function enabledClasses(config: DataPolicyConfig, target: EgressTarget): Set<DataClass> {
  const set = new Set<DataClass>();
  // Секреты — по отдельному флагу: политика «не отдаём секреты даже доверенному»
  // (§6 спеки 2026-10-19) держится дефолтом `true`, но оператор с полностью
  // локальным стеком может её выключить (INV-S5 спеки 2026-10-20).
  // `undefined` (конфиг без нового ключа) = прежнее поведение — секреты прячем.
  if (config.egress.secrets !== false) set.add("secret");
  // `trusted` покрывает оба вида цели: доверенный провайдер (loopback/allowlist)
  // и loopback-клиент webui (E2). `kind` сам по себе больше не форсирует редакцию.
  if (!target.trusted) {
    const e = config.egress;
    if (e.paths) set.add("path");
    if (e.machine) {
      set.add("machine");
      set.add("env");
    }
    if (e.pii) set.add("pii");
    if (e.fileContent) set.add("file-content");
  }
  // Явный `allow` в classActions отключает класс даже при включённом флаге.
  for (const cls of DATA_CLASSES) {
    if (set.has(cls) && config.classActions?.[cls] === "allow") set.delete(cls);
  }
  return set;
}

/** Действие для класса на цели: allow/audit/redact/block (с глобальным audit-режимом). */
export function actionForClass(
  config: DataPolicyConfig,
  target: EgressTarget,
  cls: DataClass,
): PolicyAction {
  if (!enabledClasses(config, target).has(cls)) return "allow";
  if (config.mode === "audit") return "audit";
  const explicit = config.classActions?.[cls];
  if (explicit && ACTIONS.has(explicit)) return explicit;
  return "redact";
}

/** Порог уверенности для класса: override или общий minConfidence. */
export function thresholdFor(config: DataPolicyConfig, cls: DataClass): number {
  const override = config.confidenceOverrides?.[cls];
  if (typeof override === "number" && Number.isFinite(override)) return override;
  return config.minConfidence;
}

/** Валидация `classActions`: объект с допустимыми классами и действиями. */
export function validClassActions(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const [cls, action] of Object.entries(value as Record<string, unknown>)) {
    if (!ALL_CLASSES.has(cls) || typeof action !== "string" || !ACTIONS.has(action)) return false;
  }
  return true;
}

/** Валидация `confidenceOverrides`: объект класс→число 0.05..0.9. */
export function validConfidenceOverrides(value: unknown): boolean {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  for (const [cls, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!ALL_CLASSES.has(cls) || typeof raw !== "number" || !Number.isFinite(raw)) return false;
    if (raw < 0.05 || raw > 0.9) return false;
  }
  return true;
}

/** Валидация `responseClasses`: массив допустимых классов. */
export function validResponseClasses(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every((item) => typeof item === "string" && ALL_CLASSES.has(item))
  );
}

const FLAG_RE = /^[ims u]*$/;
const ALLOWED_FLAGS = new Set(["i", "m", "s", "u"]);

/** Валидация `customRules`: форма, лимиты, компилируемость regex. */
export function validCustomRules(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 64) return false;
  for (const raw of value) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return false;
    const rule = raw as Partial<CustomRule>;
    if (typeof rule.name !== "string" || rule.name.length < 1 || rule.name.length > 64) return false;
    if (typeof rule.pattern !== "string" || rule.pattern.length < 1 || rule.pattern.length > 500) {
      return false;
    }
    if (rule.flags !== undefined) {
      if (typeof rule.flags !== "string" || !FLAG_RE.test(rule.flags)) return false;
      for (const ch of rule.flags) if (!ALLOWED_FLAGS.has(ch)) return false;
    }
    if (rule.dataClass !== undefined && !ALL_CLASSES.has(rule.dataClass)) return false;
    if (
      rule.confidence !== undefined &&
      (typeof rule.confidence !== "number" ||
        !Number.isFinite(rule.confidence) ||
        rule.confidence < 0.05 ||
        rule.confidence > 1)
    ) {
      return false;
    }
    try {
      new RegExp(rule.pattern, rule.flags ?? "");
    } catch {
      return false;
    }
  }
  return true;
}
