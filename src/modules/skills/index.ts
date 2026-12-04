// Публичная поверхность скиллов: загрузчик, модуль и типы метаданных.
export { SkillsLoader, resolveBuiltinSkillsDir } from "./loader";
export { SkillsModule } from "./module";
export { CATALOG_LIMIT, LARGE_CATALOG_LIMIT } from "./catalog";
export { SkillUsage, SKILL_USAGE_FILE } from "./usage";
export type { SkillKind, SkillMeta } from "./loader";
export type { LoadResult } from "./module";
