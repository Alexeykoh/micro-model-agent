/** Общее состояние каталога скиллов: разделяется всеми сессионными форками. */
import { CATALOG_LIMIT } from "./catalog";
import { SessionLoadedEvents } from "./loaded-events";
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
  /** Все изменения загруженного набора, помеченные сессией (для SSE). */
  sessionEvents: SessionLoadedEvents;
  /** Форки по sessionId — для REST `?sessionId=` и приветствия SSE. */
  sessions: Map<string, { getLoaded(): SkillMeta[] }>;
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
    sessionEvents: new SessionLoadedEvents(),
    sessions: new Map(),
  };
}
