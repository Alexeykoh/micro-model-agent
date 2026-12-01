// Нормализация `HarnessView` (H18.2): детерминированный порядок и стабильные
// ключи. Без I/O, сети и импортов ядра.
//
// CRLF → LF во всех текстах, дедуп/сортировка наборов тулов, скиллов, файлов
// памяти и предупреждений. Каноническая сериализация сортирует ключи объектов,
// поэтому побайтовый вывод на одной фикстуре не зависит от порядка вставки.
import { systemHash } from "../../llm/request-snapshot";
import type {
  HarnessBlock,
  HarnessConfig,
  HarnessMemory,
  HarnessSkills,
  HarnessTool,
  HarnessView,
  HarnessWarning,
} from "./types";

/** Вход среза конфига: те же поля, все необязательны. */
export type HarnessConfigInput = HarnessConfig;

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

/** Короткий SHA-256 (16 hex) в той же форме, что `LlmRequestSnapshot.systemSha256`. */
export function sha256Short(text: string): string {
  return systemHash(text);
}

/**
 * Тулы в стабильном порядке: дедуп по имени (первое вхождение — порядок
 * снимка) и сортировка по имени. Diff не зависит от порядка отправки.
 */
export function normalizeTools(tools: readonly HarnessTool[]): HarnessTool[] {
  const byName = new Map<string, HarnessTool>();
  for (const tool of tools) {
    if (tool.name.length === 0 || byName.has(tool.name)) continue;
    byName.set(tool.name, {
      name: tool.name,
      ...(tool.description !== undefined
        ? { description: normalizeText(tool.description) }
        : {}),
      ...(tool.descriptionClipped === true ? { descriptionClipped: true } : {}),
      ...(tool.parametersSha256 !== undefined
        ? { parametersSha256: tool.parametersSha256 }
        : {}),
      ...(typeof tool.parametersChars === "number"
        ? { parametersChars: tool.parametersChars }
        : {}),
    });
  }
  return [...byName.values()].sort((a, b) => compareNames(a.name, b.name));
}

/** Блоки сохраняют порядок сборки: это порядок системного промпта, а не набор. */
export function normalizeBlocks(blocks: readonly HarnessBlock[]): HarnessBlock[] {
  return blocks.map((block) => ({
    label: normalizeText(block.label),
    priority: block.priority,
    tokens: block.tokens,
    included: block.included,
  }));
}

/** Имена скиллов отсортированы и дедуплицированы; `available` не пересчитываем. */
export function normalizeSkills(skills: HarnessSkills): HarnessSkills {
  return {
    available: skills.available,
    names:
      skills.names === null
        ? null
        : [...new Set(skills.names.map(normalizeText))].sort(compareNames),
  };
}

/** Файлы памяти: дедуп по имени и сортировка (размеры — как передал источник). */
export function normalizeMemory(memory: HarnessMemory): HarnessMemory {
  if (memory.files === null) return { preferences: memory.preferences, files: null };
  const byName = new Map<string, { name: string; bytes: number }>();
  for (const file of memory.files) {
    if (file.name.length === 0 || byName.has(file.name)) continue;
    byName.set(file.name, { name: normalizeText(file.name), bytes: file.bytes });
  }
  return {
    preferences: memory.preferences,
    files: [...byName.values()].sort((a, b) => compareNames(a.name, b.name)),
  };
}

/** Срез конфига: пустые поля не выдумываем, списки стабильны. */
export function normalizeConfig(config: HarnessConfigInput): HarnessConfig {
  return {
    ...(config.provider !== undefined ? { provider: config.provider } : {}),
    ...(config.model !== undefined ? { model: config.model } : {}),
    ...(config.contextWindow !== undefined
      ? { contextWindow: config.contextWindow }
      : {}),
    ...(config.promptProfile !== undefined
      ? { promptProfile: config.promptProfile }
      : {}),
    ...(config.defaultTags !== undefined
      ? { defaultTags: [...new Set(config.defaultTags)].sort(compareNames) }
      : {}),
    ...(config.alwaysOn !== undefined
      ? { alwaysOn: [...new Set(config.alwaysOn)].sort(compareNames) }
      : {}),
  };
}

/** Предупреждения: дедуп по `code|detail`, сортировка по коду (байтовая стабильность). */
export function normalizeWarnings(warnings: readonly HarnessWarning[]): HarnessWarning[] {
  const seen = new Set<string>();
  const out: HarnessWarning[] = [];
  for (const warning of warnings) {
    const key = `${warning.code}\u0000${warning.detail ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      code: warning.code,
      ...(warning.detail !== undefined ? { detail: warning.detail } : {}),
    });
  }
  return out.sort((a, b) => {
    const byCode = compareNames(a.code, b.code);
    return byCode !== 0 ? byCode : compareNames(a.detail ?? "", b.detail ?? "");
  });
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
 * Побайтово стабильная сериализация `HarnessView`: ключи отсортированы,
 * отступ 2, завершающий перевод строки.
 */
export function serializeHarnessView(view: HarnessView): string {
  return `${JSON.stringify(canonicalize(view), null, 2)}\n`;
}
