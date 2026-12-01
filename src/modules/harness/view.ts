// HarnessView — единая нормализованная форма эффективного harness'а (H18.2).
//
// Один тип для двух источников:
// - `session` — первый `llm_request` из `session.jsonl` (что реально ушло в сеть);
// - `live` — сборка из живых зависимостей (assembler, скиллы, память, конфиг).
//
// Здесь только типы и чистая нормализация: без I/O, сети и глобального
// состояния. Задача нормализации — детерминированный порядок и стабильные
// ключи, чтобы show/diff и validate не дублировали логику, а побайтовый вывод
// на одной фикстуре совпадал между запусками и платформами.
import { systemHash } from "../../llm/request-snapshot";

/** Источник представления. */
export type HarnessViewSource = "session" | "live";

/** Секции, которых у источника нет (а не «пустые»). */
export type HarnessMissingSection =
  | "system"
  | "tools"
  | "blocks"
  | "skills"
  | "memory"
  | "config";

/** Эффективный системный промпт: текст и его корреляторы. */
export interface HarnessSystemView {
  /** SHA-256, первые 16 hex (как `LlmRequestSnapshot.systemSha256`). */
  sha256: string;
  /** Длина полного system до обрезки снимком; у live — длина собранного. */
  chars: number;
  /** Снимок обрезал system по капу (live никогда не обрезает). */
  clipped: boolean;
  /** Текст system (у session — уже обрезанный снимком, если `clipped`). */
  text: string;
}

/** Тул в схеме запроса: имя, описание и коррелятор параметров. */
export interface HarnessToolView {
  name: string;
  description: string;
  /** Описание обрезано капом снимка. */
  descriptionClipped: boolean;
  /** SHA-256 `JSON.stringify(parameters)`, 16 hex; null — схема неизвестна. */
  paramsSha256: string | null;
  /** Длина JSON-схемы параметров; 0 — неизвестна. */
  paramsChars: number;
}

/** Блок системного промпта: кто, сколько токенов, вошёл ли в бюджет. */
export interface HarnessBlockView {
  source: string | null;
  label: string;
  priority: string;
  tokens: number;
  included: boolean;
  reason: string | null;
}

/** Скилл, доступный harness'у (метаданные, без тела — size его меряет). */
export interface HarnessSkillView {
  name: string;
  description: string;
  keywords: string[];
  /** Длина тела скилла в символах (0 — тело не передано). */
  size: number;
}

/** Хвост памяти, попадающий в системный промпт. */
export interface HarnessMemoryView {
  tail: string;
  chars: number;
}

/** Релевантный срез конфига, влияющий на эффективный harness. */
export interface HarnessConfigView {
  model: string | null;
  contextWindow: number | null;
  /** Доля окна под system prompt (`contextBudget.systemPrompt`). */
  systemFraction: number | null;
  /** Доля окна под резерв ответа (`contextBudget.responseReserve`). */
  reserveFraction: number | null;
  promptProfile: string | null;
  /** Активные теги тулов (порядок нормализован). */
  activeToolTags: string[];
}

/** Вход среза конфига: поля необязательны, null допустим. */
export interface HarnessConfigInput {
  model?: string | null;
  contextWindow?: number | null;
  systemFraction?: number | null;
  reserveFraction?: number | null;
  promptProfile?: string | null;
  activeToolTags?: readonly string[];
}

/** Единая форма: оба источника возвращают ровно этот тип. */
export interface HarnessView {
  source: HarnessViewSource;
  system: HarnessSystemView;
  tools: HarnessToolView[];
  blocks: HarnessBlockView[];
  skills: HarnessSkillView[];
  memory: HarnessMemoryView | null;
  config: HarnessConfigView | null;
  /** Эффективный harness неполон (снимок/бюджет урезали содержимое). */
  truncated: boolean;
  missing: HarnessMissingSection[];
}

/** Семантический порядок секций в `missing` (не алфавитный, чтобы не менялся). */
const MISSING_ORDER: readonly HarnessMissingSection[] = [
  "system",
  "tools",
  "blocks",
  "skills",
  "memory",
  "config",
];

/** CRLF → LF: один и тот же harness на Windows и POSIX должен совпадать байт в байт. */
export function normalizeText(text: string): string {
  return text.replace(/\r\n/g, "\n");
}

/** Порядок без `localeCompare` — он зависит от локали процесса. */
function compareNames(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Стабильный список отсутствующих секций. */
export function normalizeMissing(
  missing: readonly HarnessMissingSection[],
): HarnessMissingSection[] {
  const present = new Set(missing);
  return MISSING_ORDER.filter((section) => present.has(section));
}

/**
 * Тулы в стабильном порядке: дедуп по имени (первое вхождение — порядок
 * снимка) и сортировка по имени. Diff не зависит от порядка отправки.
 */
export function normalizeTools(tools: readonly HarnessToolView[]): HarnessToolView[] {
  const byName = new Map<string, HarnessToolView>();
  for (const tool of tools) {
    if (tool.name.length === 0 || byName.has(tool.name)) continue;
    byName.set(tool.name, {
      name: tool.name,
      description: normalizeText(tool.description),
      descriptionClipped: tool.descriptionClipped,
      paramsSha256: tool.paramsSha256,
      paramsChars: tool.paramsChars,
    });
  }
  return [...byName.values()].sort((a, b) => compareNames(a.name, b.name));
}

/** Скиллы в стабильном порядке: дедуп по имени, сортировка по имени. */
export function normalizeSkills(skills: readonly HarnessSkillView[]): HarnessSkillView[] {
  const byName = new Map<string, HarnessSkillView>();
  for (const skill of skills) {
    if (skill.name.length === 0 || byName.has(skill.name)) continue;
    byName.set(skill.name, {
      name: skill.name,
      description: normalizeText(skill.description),
      keywords: [...new Set(skill.keywords.map(normalizeText))].sort(compareNames),
      size: skill.size,
    });
  }
  return [...byName.values()].sort((a, b) => compareNames(a.name, b.name));
}

/**
 * Блоки сохраняют порядок сборки: это порядок системного промпта, а не набор.
 * Нормализуются только необязательные поля (`source`/`reason` → null).
 */
export function normalizeBlocks(blocks: readonly HarnessBlockView[]): HarnessBlockView[] {
  return blocks.map((block) => ({
    source: block.source ?? null,
    label: normalizeText(block.label),
    priority: block.priority,
    tokens: block.tokens,
    included: block.included,
    reason: block.reason ?? null,
  }));
}

/** Срез конфига с null-дефолтами и стабильным порядком тегов. */
export function normalizeConfig(config: HarnessConfigInput): HarnessConfigView {
  return {
    model: config.model ?? null,
    contextWindow: config.contextWindow ?? null,
    systemFraction: config.systemFraction ?? null,
    reserveFraction: config.reserveFraction ?? null,
    promptProfile: config.promptProfile ?? null,
    activeToolTags: [...new Set(config.activeToolTags ?? [])].sort(compareNames),
  };
}

/** Короткий SHA-256 (16 hex) в той же форме, что `LlmRequestSnapshot.systemSha256`. */
export function sha256Short(text: string): string {
  return systemHash(text);
}

/** Рекурсивно сортирует ключи объектов; массивы сохраняют порядок. */
function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => canonicalize(item));
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort(compareNames)) {
      const item = record[key];
      if (item !== undefined) out[key] = canonicalize(item);
    }
    return out;
  }
  return value;
}

/**
 * Побайтово стабильная сериализация HarnessView: ключи отсортированы, отступ
 * 2, завершающий перевод строки. На одной фикстуре результат не зависит от
 * порядка вставки полей и локали.
 */
export function serializeHarnessView(view: HarnessView): string {
  return `${JSON.stringify(canonicalize(view), null, 2)}\n`;
}
