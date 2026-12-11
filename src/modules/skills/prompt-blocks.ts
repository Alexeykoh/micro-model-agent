/** Построение промпт-блоков скиллов (вынесено из module.ts ради потолка 300 строк). */
import type { PromptBlock } from "../../core/types";
import { estimateTokens } from "../../llm/token-counter";
import { buildCatalogBlock, buildLoadedBlock } from "./catalog";
import type { SkillsCatalog } from "./catalog-state";
import type { SkillMeta } from "./loader";

/** Компактный каталог: топ-N по использованию, имена без описаний. */
export function catalogBlock(catalog: SkillsCatalog): PromptBlock | null {
  return buildCatalogBlock(catalog.skills, catalog.usage, catalog.catalogLimit);
}

/** Тела загруженных скиллов: низкий приоритет и хвост промпта. */
export function loadedBlock(loaded: SkillMeta[]): PromptBlock | null {
  return buildLoadedBlock(loaded);
}

/** Каталог и тела — отдельными блоками: тела деградируют независимо. */
export function buildPromptBlocks(catalog: SkillsCatalog, loaded: SkillMeta[]): PromptBlock[] {
  const blocks: PromptBlock[] = [];
  const catalogPart = catalogBlock(catalog);
  if (catalogPart) blocks.push(catalogPart);
  const loadedPart = loadedBlock(loaded);
  if (loadedPart) blocks.push(loadedPart);
  return blocks;
}

/** Совместимый вход: склейка блоков в один (B19). */
export function buildSystemPromptBlock(
  catalog: SkillsCatalog,
  loaded: SkillMeta[],
): PromptBlock | null {
  const blocks = buildPromptBlocks(catalog, loaded);
  if (blocks.length === 0) return null;
  const content = blocks.map((b) => b.content).join("\n\n");
  return {
    source: "skills",
    label: "skills",
    content,
    priority: "normal",
    essential: false,
    estimatedTokens: estimateTokens(content),
  };
}
