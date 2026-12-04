/**
 * Контракт build composition (W-BC0): манифест `edition`, каталог ссылок и
 * результаты read-only проверки/описания. Применение (BC1/BC3) сюда не входит:
 * здесь нет записи конфига, событий и lifecycle-хуков.
 *
 * Инварианты: неизвестный модуль/тул/плагин/поверхность, отсутствующий
 * critical-модуль, несовместимая версия, конфликт владельцев ключа и
 * managed-ослабление — ошибки, а не «работа по умолчанию» (INV-BC-1/6/7/9).
 */

/** Допустимый источник patch-слоя (URL-схема, не значение секрета). */
export const BUILD_SOURCE_SCHEMES = [
  "managed",
  "local",
  "project",
  "home",
  "cli",
] as const;

export type BuildSourceScheme = (typeof BUILD_SOURCE_SCHEMES)[number];

/** Происхождение слоя: выводится из схемы `source` (H02 §5.2). */
export const BUILD_ORIGINS = [
  "local-distribution",
  "home",
  "project",
  "cli",
  "managed",
] as const;

export type BuildOrigin = (typeof BUILD_ORIGINS)[number];

/** Политика приходит ссылкой; подписанная доставка — отдельная волна. */
export const BUILD_POLICY_PROVIDERS = ["local-file", "signed-remote"] as const;

export type BuildPolicyProvider = (typeof BUILD_POLICY_PROVIDERS)[number];

/** Патч-слой манифеста. `origin` нормализуется валидатором из `source`. */
export interface BuildPatchLayer {
  id: string;
  source: string;
  origin: BuildOrigin;
  order: number;
  /** Канонические ключи реестра; значения не публикуются в describe. */
  values: Record<string, unknown>;
  label?: string;
}

export interface BuildPolicy {
  provider: BuildPolicyProvider;
  ref: string | null;
}

/** Нормализованный манифест edition. */
export interface BuildManifest {
  edition: string;
  version: string;
  base: string;
  modules: { include: string[]; exclude: string[] };
  tools: { tags: string[]; deny: string[] };
  plugins: { bundles: string[]; allowlist: string[] };
  patches: BuildPatchLayer[];
  surfaces: string[];
  policy: BuildPolicy;
  integrity?: { digest: string };
}

/** Статическая запись модуля — берётся из реальных `ModuleDef`, не выдумана. */
export interface BuildModuleEntry {
  name: string;
  critical: boolean;
}

export interface BuildToolEntry {
  name: string;
  tags: readonly string[];
}

/**
 * Каталог ссылок для валидатора. В проде строится из реальных реестров
 * (`defaultBuildCatalog`); в тестах подменяется, чтобы проверить fail closed
 * без запуска bootstrap.
 */
export interface BuildCatalog {
  modules: readonly BuildModuleEntry[];
  tools: readonly BuildToolEntry[];
  plugins: readonly string[];
  surfaces: readonly string[];
  /** Идентификаторы базового набора (сейчас только `core-v1`). */
  bases: readonly string[];
  /** Текущая версия ядра из package.json. */
  mmaVersion: string;
}

export type BuildIssueCode =
  | "yaml-invalid"
  | "root-not-object"
  | "missing-field"
  | "unknown-field"
  | "invalid-field"
  | "unknown-source"
  | "origin-conflict"
  | "duplicate-layer-id"
  | "key-conflict"
  | "managed-conflict"
  | "unknown-module"
  | "critical-module-excluded"
  | "unknown-tool"
  | "unknown-plugin"
  | "unknown-surface"
  | "unknown-base"
  | "version-invalid"
  | "version-incompatible"
  | "secret-in-manifest"
  | "pii-in-manifest"
  | "integrity-mismatch";

/**
 * Ошибка валидации. `message` — техническая деталь (имена/пути), не значение
 * секрета: пользовательский шаблон и i18n живут в CLI.
 */
export interface BuildIssue {
  code: BuildIssueCode;
  path: string;
  message: string;
}

export interface BuildValidationReport {
  ok: boolean;
  path: string;
  edition: string | null;
  revision: string | null;
  issues: BuildIssue[];
}

/** Слой в дампе: только метки, ключи и fingerprint, без `values` (INV-BC-6). */
export interface BuildLayerView {
  id: string;
  source: string;
  origin: BuildOrigin;
  order: number;
  label: string;
  fingerprint: string;
  keys: string[];
}

/** Разрешённые наборы в describe поставки (W-BC4): без значений конфига. */
export interface BuildResolvedSetsView {
  modules: string[];
  tools: string[];
  plugins: string[];
  commands: string[];
  panels: string[];
  surfaces: string[];
}

/** Результат `mma build describe`: итоговые метки/пути без секретов. */
export interface BuildDescribeView {
  schemaVersion: 1;
  active: boolean;
  manifestPath: string;
  edition: string | null;
  revision: string | null;
  base: string | null;
  modules: { include: string[]; exclude: string[] };
  tools: { tags: string[]; deny: string[] };
  plugins: { bundles: string[]; allowlist: string[] };
  surfaces: string[];
  policy: BuildPolicy | null;
  layers: BuildLayerView[];
  issues: BuildIssue[];
  /** Только для артефакта поставки: что реально активирует edition. */
  resolved?: BuildResolvedSetsView;
}
