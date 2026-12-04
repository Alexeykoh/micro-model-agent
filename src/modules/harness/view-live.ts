// Источник `live`: `HarnessView` из текущей сборки (H18.2, спека
// docs/specs/2026-12-01-harness-inspect-design.md §3.1/§4.4).
//
// Ядро не импортируем: `agent.getSystemPromptInfo()`, `ToolExecutor.getToolDefinitions`,
// `skillsModule.getAvailable()`, `memoryStore` и `config` приходят инъекцией —
// сборка тестируется без bootstrap, сервера и глобального состояния. Модуль
// ничего не пишет и не ходит в сеть.
import { SNAPSHOT_LIMITS } from "../../llm/request-snapshot";
import {
  normalizeBlocks,
  normalizeConfig,
  normalizeMemory,
  normalizeSkills,
  normalizeText,
  normalizeTools,
  normalizeWarnings,
  sha256Short,
} from "./view";
import type { HarnessConfigInput } from "./view";
import {
  HARNESS_SCHEMA,
  type HarnessBlock,
  type HarnessParams,
  type HarnessTool,
  type HarnessView,
  type HarnessWarning,
} from "./types";

/** Система из `getSystemPromptInfo()` — тот же шов, что `/sysprompt`. */
export interface LiveSystemInfo {
  text: string;
  /** `getSystemPromptInfo().tokenCount` (та же линейка, что бюджет). */
  tokenCount: number;
  /** `getSystemPromptInfo().budget`. */
  budget: number;
  blocks: ReadonlyArray<HarnessBlock>;
}

/** Тул из `ToolExecutor.getToolDefinitions(activeTags)` (структурное подмножество). */
export interface LiveToolInput {
  name: string;
  description?: string;
  /** JSON-схема параметров, как она уходит на провод. */
  parameters?: unknown;
}

/** Скилл из `skillsModule.getAvailable()` (нужно только имя). */
export interface LiveSkillInput {
  name: string;
}

/** Память: преференсы и размеры append-only файлов. */
export interface LiveMemoryInput {
  preferences: Readonly<Record<string, string>>;
  files: ReadonlyArray<{ name: string; bytes: number }>;
}

/** Всё, что live-сборке нужно снаружи (никаких скрытых глобалов). */
export interface LiveHarnessDeps {
  /** Момент сборки: live-источник не имеет собственного `ts` в логе. */
  ts: string;
  provider?: string;
  system: LiveSystemInfo;
  tools?: readonly LiveToolInput[];
  skills?: readonly LiveSkillInput[];
  memory?: LiveMemoryInput;
  params?: HarnessParams;
  config?: HarnessConfigInput;
  /** Дополнительные предупреждения вызывающего (например, деградация модуля). */
  warnings?: readonly HarnessWarning[];
}

/** Тот же клип, что `SNAPSHOT_LIMITS.toolDescription` в снимке запроса. */
function clipDescription(text: string): { description: string; clipped: boolean } {
  const cap = SNAPSHOT_LIMITS.toolDescription;
  if (text.length <= cap) return { description: text, clipped: false };
  return {
    description: `${text.slice(0, cap)}… [truncated from ${text.length} chars]`,
    clipped: true,
  };
}

/** Коррелятор JSON-схемы; битая схема реестра не роняет диагностику. */
function paramsOf(parameters: unknown): { sha?: string; chars?: number } {
  if (parameters === undefined) return {};
  try {
    const json = JSON.stringify(parameters);
    if (typeof json !== "string") return {};
    return { sha: sha256Short(json), chars: json.length };
  } catch {
    // Циклическая/BigInt-схема — дефект тула, но показ harness'а важнее:
    // помечаем схему неизвестной, а не валим весь view.
    return {};
  }
}

function toolView(tool: LiveToolInput): HarnessTool {
  const params = paramsOf(tool.parameters);
  const description = tool.description === undefined ? undefined : clipDescription(tool.description);
  return {
    name: tool.name,
    ...(description !== undefined ? { description: description.description } : {}),
    ...(description?.clipped === true ? { descriptionClipped: true } : {}),
    ...(params.sha !== undefined ? { parametersSha256: params.sha } : {}),
    ...(params.chars !== undefined ? { parametersChars: params.chars } : {}),
  };
}

/**
 * Собрать живое представление эффективного harness'а.
 *
 * `coverage` честная: не переданная зависимость — `none` и отсутствующая
 * секция, а не выдуманный пустой объект.
 */
export function buildHarnessViewLive(deps: LiveHarnessDeps): HarnessView {
  const systemText = normalizeText(deps.system.text);
  const config = deps.config === undefined ? undefined : normalizeConfig(deps.config);
  const provider = deps.provider ?? config?.provider;
  const skillNames =
    deps.skills === undefined
      ? undefined
      : [...new Set(deps.skills.map((skill) => skill.name))];
  const skills =
    skillNames === undefined
      ? undefined
      : normalizeSkills({ available: skillNames.length, names: skillNames });
  const memory =
    deps.memory === undefined
      ? undefined
      : normalizeMemory({
          preferences: Object.keys(deps.memory.preferences).length,
          files: deps.memory.files.map((file) => ({ name: file.name, bytes: file.bytes })),
        });

  return {
    schema: HARNESS_SCHEMA,
    source: {
      kind: "live",
      ts: deps.ts,
      ...(provider !== undefined ? { provider } : {}),
    },
    coverage: {
      system: "full",
      blocks: "full",
      tools: deps.tools === undefined ? "none" : "full",
      skills: skills === undefined ? "none" : "full",
      memory: memory === undefined ? "none" : "full",
      config: config === undefined ? "none" : "full",
    },
    system: {
      sha256: sha256Short(systemText),
      chars: systemText.length,
      text: systemText,
      clipped: false,
      tokens: deps.system.tokenCount,
      budget: deps.system.budget,
      blocks: normalizeBlocks(deps.system.blocks),
    },
    tools: normalizeTools((deps.tools ?? []).map(toolView)),
    ...(deps.params !== undefined ? { params: deps.params } : {}),
    ...(skills !== undefined ? { skills } : {}),
    ...(memory !== undefined ? { memory } : {}),
    ...(config !== undefined ? { config } : {}),
    warnings: normalizeWarnings(deps.warnings ?? []),
  };
}
