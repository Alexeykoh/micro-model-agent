/**
 * Модель config profile (H02 §5): упорядоченные patch-слои значений поверх
 * снимка конфига. Здесь только типы и константы — ни файлов, ни записи.
 *
 * Инварианты: владелец слоя (`id`, `source`, `origin`, `order`), значения —
 * только канонические ключи реестра, managed не ослабляется локальным
 * (INV-BC-3/7), секреты в профиль не пишутся (INV-BC-6).
 */
import type { AppConfig } from "./types";
import type { ConfigEffect } from "./effects";

/** Допустимое происхождение слоя (H02 §5.3). */
export const PROFILE_ORIGINS = [
  "local-distribution",
  "home",
  "project",
  "cli",
  "managed",
] as const;

export type ProfileOrigin = (typeof PROFILE_ORIGINS)[number];

/** Приоритет по происхождению: позднее (больше) перекрывает раннее. */
export const ORIGIN_RANK: Record<ProfileOrigin, number> = {
  "local-distribution": 10,
  home: 20,
  project: 30,
  cli: 40,
  managed: 100,
};

/** Допустимые схемы `source`; origin выводится из схемы. */
export const PROFILE_SOURCE_ORIGIN: Record<string, ProfileOrigin> = {
  managed: "managed",
  local: "local-distribution",
  home: "home",
  project: "project",
  cli: "cli",
};

/** Patch layer: плоская карта канонических ключей. */
export interface ConfigProfileLayer {
  id: string;
  source: string;
  origin: ProfileOrigin;
  order: number;
  values: Record<string, unknown>;
  label?: string;
}

/** Файл профиля (`~/.mma/config-profile.json`). */
export interface ConfigProfileFile {
  profile?: string;
  version: number;
  layers: ConfigProfileLayer[];
}

export type ProfileIssueCode =
  | "json-invalid"
  | "root-not-object"
  | "unknown-field"
  | "missing-field"
  | "invalid-field"
  | "unknown-source"
  | "origin-conflict"
  | "duplicate-id"
  | "unknown-key"
  | "alias-key"
  | "read-only"
  | "invalid-value"
  | "key-conflict"
  | "managed-conflict"
  | "secret-in-profile";

/** Ошибка валидации: `path` — `layer id → key`, значение секрета не печатается. */
export interface ConfigProfileIssue {
  code: ProfileIssueCode;
  path: string;
  message: string;
}

/** Происхождение итогового значения ключа. */
export interface ConfigAttribution {
  layerId: string;
  source: string;
  origin: ProfileOrigin;
  order: number;
}

/** Слой в дампе: метки, ключи и checksum, без публикации значений. */
export interface ConfigLayerView {
  id: string;
  source: string;
  origin: ProfileOrigin;
  order: number;
  label: string;
  checksum: string;
  keys: string[];
}

/** Успешный резолв: дерево, атрибуция, слои, revision и объединённые эффекты. */
export interface ResolvedConfigProfile {
  config: AppConfig;
  attribution: Record<string, ConfigAttribution>;
  layers: ConfigLayerView[];
  revision: string;
  effects: ConfigEffect[];
}

export type ResolveProfileResult =
  | { ok: true; resolution: ResolvedConfigProfile }
  | { ok: false; issues: ConfigProfileIssue[] };

/** Origin из схемы `source`; `null` — неизвестная схема. */
export function inferProfileOrigin(source: string): ProfileOrigin | null {
  const match = /^([a-z]+):\/\/(.+)$/.exec(source);
  if (!match || match[2].trim() === "") return null;
  return PROFILE_SOURCE_ORIGIN[match[1]] ?? null;
}

/** Слой управляется политикой (origin или схема `managed://`). */
export function isManagedLayer(layer: ConfigProfileLayer): boolean {
  return layer.origin === "managed" || inferProfileOrigin(layer.source) === "managed";
}
