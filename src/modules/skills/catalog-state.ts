/** Общее состояние каталога скиллов: разделяется всеми сессионными форками. */
import { CATALOG_LIMIT } from "./catalog";
import type { SkillMeta } from "./loader";
import type { SkillUsage } from "./usage";

/** Каталоги-источники скиллов в порядке приоритета (builtin → global → project). */
export interface SkillSources {
  builtinDir: string;
  globalDir: string;
  projectDir: string;
}

export interface SkillsCatalog {
  skills: SkillMeta[];
  sources?: SkillSources;
  usage?: SkillUsage;
  budgetOf: () => number;
  catalogLimit: number;
  /** Растёт при rescan — форки лениво вычищают исчезнувшие скиллы. */
  generation: number;
  lastReloadError: string | null;
}

export function createSkillsCatalog(
  skills: SkillMeta[],
  budgetOf: () => number,
  sources?: SkillSources,
  usage?: SkillUsage,
  catalogLimit: number = CATALOG_LIMIT,
): SkillsCatalog {
  return {
    skills,
    sources,
    usage,
    budgetOf,
    catalogLimit,
    generation: 0,
    lastReloadError: null,
  };
}
