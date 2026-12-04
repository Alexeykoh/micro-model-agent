/**
 * Живое применение и откат config profile (H02 §5.5): предыдущий снимок
 * (revision + значения без секретов) живёт под config dir, эффекты
 * применяются один раз на границе, откат возвращает прежние значения.
 *
 * Дерево пишется существующим `saveConfig`/доменами, а не прямой мутацией
 * чужих файлов (INV-19); значения — только через `setConfigValueSilent`.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { saveConfig } from "./config";
import { resolveConfigKey, setConfigValueSilent } from "./registry";
import { redactConfigSecrets } from "./redact";
import { regexReplacer, regexReviver } from "./utils";
import { computeConfigRevision, resolveConfigProfile } from "./profile-resolve";
import { coerceRawValue } from "./profile-validation";
import type { AppConfig } from "./types";
import type { ConfigEffect } from "./effects";
import type {
  ConfigProfileIssue,
  ConfigProfileLayer,
  ResolvedConfigProfile,
} from "./profile-types";

const STATE_FILE = "config-profile.state.json";

/** Предыдущий снимок применённого профиля: адресуемые значения только тронутых ключей. */
export interface ConfigProfileState {
  schemaVersion: 1;
  appliedRevision: string;
  previousRevision: string;
  appliedAt: string;
  restore: Record<string, unknown>;
}

export interface ApplyProfileResult {
  ok: boolean;
  revision: string | null;
  previousRevision: string | null;
  resolution: ResolvedConfigProfile | null;
  issues: ConfigProfileIssue[];
}

export interface RollbackProfileResult {
  ok: boolean;
  revision: string | null;
  effects: ConfigEffect[];
  issues: ConfigProfileIssue[];
}

/** Путь файла состояния под config dir. */
export function profileStatePath(configDir: string): string {
  return join(configDir, STATE_FILE);
}

/** Читает состояние; отсутствующий/битый файл — `null` (откатывать нечего). */
export function readProfileState(configDir: string): ConfigProfileState | null {
  const path = profileStatePath(configDir);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(
      readFileSync(path, "utf-8"),
      regexReviver as (key: string, value: unknown) => unknown,
    ) as Partial<ConfigProfileState>;
    if (typeof parsed.appliedRevision !== "string" || typeof parsed.restore !== "object") {
      return null;
    }
    return {
      schemaVersion: 1,
      appliedRevision: parsed.appliedRevision,
      previousRevision: typeof parsed.previousRevision === "string" ? parsed.previousRevision : "",
      appliedAt: typeof parsed.appliedAt === "string" ? parsed.appliedAt : "",
      restore: (parsed.restore ?? {}) as Record<string, unknown>,
    };
  } catch {
    // Битый state не должен подменять «нет снимка»: откат невозможен, причина —
    // отсутствие валидного снимка, а не скрытая попытка восстановить мусор.
    return null;
  }
}

function writeProfileState(configDir: string, state: ConfigProfileState): void {
  writeFileSync(profileStatePath(configDir), JSON.stringify(state, regexReplacer, 2), "utf-8");
}

/** Секретное значение не кладём в state (INV-BC-6): такой ключ не откатывается. */
function isSecretValue(key: string, value: unknown): boolean {
  const raw = JSON.stringify({ [key]: value });
  const redacted = JSON.stringify(redactConfigSecrets({ [key]: value }));
  return raw !== redacted;
}

function snapshotValues(
  base: AppConfig,
  keys: readonly string[],
): Record<string, unknown> {
  const restore: Record<string, unknown> = {};
  for (const key of keys) {
    const def = resolveConfigKey(key);
    if (!def) continue;
    const value = def.get(base);
    if (isSecretValue(key, value)) continue;
    restore[key] = structuredClone(value);
  }
  return restore;
}

/**
 * Применяет слои к базе: резолв → state → `saveConfig` → эффекты один раз.
 * @param input.applyEffects шов поверхности: объединение эффектов вызывается ровно раз.
 */
export function applyConfigProfile(input: {
  base: AppConfig;
  layers: readonly ConfigProfileLayer[];
  configDir: string;
  configPath: string;
  applyEffects?: (effects: readonly ConfigEffect[]) => void;
}): ApplyProfileResult {
  const resolved = resolveConfigProfile({ base: input.base, layers: input.layers });
  if (!resolved.ok) {
    return { ok: false, revision: null, previousRevision: null, resolution: null, issues: resolved.issues };
  }
  const { resolution } = resolved;
  const previousRevision = computeConfigRevision(input.base);
  const state: ConfigProfileState = {
    schemaVersion: 1,
    appliedRevision: resolution.revision,
    previousRevision,
    appliedAt: new Date().toISOString(),
    restore: snapshotValues(input.base, Object.keys(resolution.attribution)),
  };
  writeProfileState(input.configDir, state);
  try {
    saveConfig(resolution.config, input.configPath, input.configDir);
  } catch (error) {
    // Снимок без применённого дерева опасен (откат к «будущему»): снимаем его.
    clearProfileState(input.configDir);
    throw error;
  }
  input.applyEffects?.(resolution.effects);
  return {
    ok: true,
    revision: resolution.revision,
    previousRevision,
    resolution,
    issues: [],
  };
}

/** Возвращает предыдущий снимок и переприменяет эффекты один раз. */
export function rollbackConfigProfile(input: {
  config: AppConfig;
  configDir: string;
  configPath: string;
  applyEffects?: (effects: readonly ConfigEffect[]) => void;
}): RollbackProfileResult {
  const state = readProfileState(input.configDir);
  if (!state) return { ok: false, revision: null, effects: [], issues: [] };
  const effects: ConfigEffect[] = [];
  const issues: ConfigProfileIssue[] = [];
  for (const key of Object.keys(state.restore).sort()) {
    const def = resolveConfigKey(key);
    const raw = def ? coerceRawValue(def, state.restore[key]) : { ok: false as const };
    if (!def || !raw.ok) {
      issues.push({ code: "invalid-value", path: key, message: `cannot restore "${key}"` });
      continue;
    }
    const written = setConfigValueSilent(input.config, key, raw.raw);
    if (!written.ok) {
      issues.push({ code: "invalid-value", path: key, message: `cannot restore "${key}"` });
      continue;
    }
    for (const effect of written.effects) {
      if (!effects.includes(effect)) effects.push(effect);
    }
  }
  if (issues.length > 0) return { ok: false, revision: null, effects: [], issues: issues };
  saveConfig(input.config, input.configPath, input.configDir);
  input.applyEffects?.(effects);
  clearProfileState(input.configDir);
  return { ok: true, revision: computeConfigRevision(input.config), effects, issues: [] };
}

/** Удаляет снимок после успешного отката или при отмене применения. */
export function clearProfileState(configDir: string): void {
  const path = profileStatePath(configDir);
  if (existsSync(path)) unlinkSync(path);
}
