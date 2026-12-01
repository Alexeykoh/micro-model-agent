// Источник `live`: эффективный harness из живых зависимостей (H18.2).
//
// Ядро не импортируем: блоки строит существующий assembler
// (`assembleDynamicPromptBlocks`), бюджетирует существующий `PromptBuilder`,
// а сюда оба приходят инъекцией. Поэтому сборка тестируется без сервера,
// bootstrap и глобального состояния. Модуль ничего не пишет и не ходит в сеть.
import {
  normalizeConfig,
  normalizeMissing,
  normalizeSkills,
  normalizeText,
  normalizeTools,
  sha256Short,
} from "./view";
import type {
  HarnessBlockView,
  HarnessConfigInput,
  HarnessMissingSection,
  HarnessSkillView,
  HarnessToolView,
  HarnessView,
} from "./view";

/** Блок на входе — структурно совместим с `PromptBlock` ядра. */
export interface HarnessPromptBlockInput {
  content: string;
  source?: string;
  label?: string;
  priority: "critical" | "high" | "normal" | "low";
  essential: boolean;
  estimatedTokens: number;
  tail?: boolean;
  degraded?: { reason: string };
}

/** Поблочная разбивка после бюджетирования — структурно совместима с `BlockBuildInfo`. */
export interface HarnessPromptBlockInfo {
  source?: string;
  label: string;
  priority: string;
  tokens: number;
  included: boolean;
  reason?: string;
}

/** Итог сборки — структурно совместим с `BuildResult` ядра. */
export interface HarnessPromptBuild {
  prompt: string;
  blocks: HarnessPromptBlockInfo[];
}

/** Бюджетирование блоков; в CLI — обёртка над `PromptBuilder`. */
export type HarnessPromptBuilder = (
  blocks: readonly HarnessPromptBlockInput[],
) => HarnessPromptBuild;

/** Скилл глазами live-источника — структурно совместим с `SkillMeta`. */
export interface LiveSkillInput {
  name: string;
  description?: string;
  keywords?: readonly string[];
  /** Тело скилла; нужно только для `size`, в представление не попадает. */
  content?: string;
}

/** Тул глазами live-источника: схема как уходит в запрос. */
export interface LiveToolInput {
  name: string;
  description?: string;
  /** JSON-схема параметров; undefined — схема неизвестна. */
  parameters?: unknown;
}

/** Всё, что live-сборке нужно снаружи (никаких скрытых глобалов). */
export interface LiveHarnessDeps {
  /** Блоки от существующего assembler'а, в порядке сборки. */
  blocks: readonly HarnessPromptBlockInput[];
  /** Бюджетирование блоков существующим `PromptBuilder`. */
  buildPrompt: HarnessPromptBuilder;
  /** undefined — источник не дал скиллов (секция missing); [] — скиллов нет. */
  skills?: readonly LiveSkillInput[];
  /** undefined — источник не дал память; null/"" — памяти нет. */
  memoryTail?: string | null;
  config?: HarnessConfigInput;
  /** undefined — набор тулов неизвестен; [] — тулов нет. */
  tools?: readonly LiveToolInput[];
}

/** Коррелятор JSON-схемы; битая схема реестра не роняет диагностику. */
function paramsOf(parameters: unknown): { sha: string | null; chars: number } {
  if (parameters === undefined) return { sha: null, chars: 0 };
  try {
    const json = JSON.stringify(parameters);
    if (typeof json !== "string") return { sha: null, chars: 0 };
    return { sha: sha256Short(json), chars: json.length };
  } catch {
    // Циклическая/BigInt-схема — дефект тула, но показ harness'а важнее:
    // помечаем схему неизвестной, а не валим весь diff.
    return { sha: null, chars: 0 };
  }
}

function toolView(tool: LiveToolInput): HarnessToolView {
  const params = paramsOf(tool.parameters);
  return {
    name: tool.name,
    description: tool.description ?? "",
    descriptionClipped: false,
    paramsSha256: params.sha,
    paramsChars: params.chars,
  };
}

function skillView(skill: LiveSkillInput): HarnessSkillView {
  return {
    name: skill.name,
    description: skill.description ?? "",
    keywords: [...(skill.keywords ?? [])],
    size: (skill.content ?? "").length,
  };
}

function blockView(block: HarnessPromptBlockInfo): HarnessBlockView {
  return {
    source: block.source ?? null,
    label: block.label,
    priority: block.priority,
    tokens: block.tokens,
    included: block.included,
    reason: block.reason ?? null,
  };
}

/**
 * Собрать живое представление эффективного harness'а.
 *
 * `truncated` здесь означает «эффективный harness неполон»: бюджет выбросил
 * хотя бы один блок (у снимка то же поле означает усечение по капу).
 */
export function buildLiveHarnessView(deps: LiveHarnessDeps): HarnessView {
  const build = deps.buildPrompt(deps.blocks);
  const systemText = normalizeText(build.prompt);
  const missing: HarnessMissingSection[] = [];
  if (deps.tools === undefined) missing.push("tools");
  if (deps.skills === undefined) missing.push("skills");
  if (deps.memoryTail === undefined) missing.push("memory");
  if (deps.config === undefined) missing.push("config");

  const memoryTail = deps.memoryTail === undefined ? "" : normalizeText(deps.memoryTail ?? "");

  return {
    source: "live",
    system: {
      sha256: sha256Short(systemText),
      chars: systemText.length,
      clipped: false,
      text: systemText,
    },
    tools: normalizeTools((deps.tools ?? []).map(toolView)),
    blocks: build.blocks.map(blockView),
    skills: normalizeSkills((deps.skills ?? []).map(skillView)),
    memory: memoryTail.length > 0 ? { tail: memoryTail, chars: memoryTail.length } : null,
    config: deps.config === undefined ? null : normalizeConfig(deps.config),
    truncated: build.blocks.some((block) => !block.included),
    missing: normalizeMissing(missing),
  };
}
