// Источник `session`: эффективный harness из ПЕРВОГО `llm_request` в
// `session.jsonl` (H18.2).
//
// Снимок запроса — единственное место, где записано, что реально ушло в сеть
// после DLP. Берём первый вызов, а не последний: он ближе всего к стартовому
// состоянию harness'а, где скиллы/память ещё не загружены по ходу и нет
// накопленной истории. Файл не пишем, сеть не трогаем.
import { readFileSync } from "node:fs";
import { normalizeMissing, normalizeText, normalizeTools, sha256Short } from "./view";
import type { HarnessToolView, HarnessView } from "./view";

/** Секции, которых у лога нет по определению: снимок их не фиксирует. */
const SESSION_MISSING = ["blocks", "skills", "memory", "config"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Снимок из записи `{type:"llm_request", llmRequest:{...}}`; иначе null. */
function snapshotOf(entry: unknown): Record<string, unknown> | null {
  if (!isRecord(entry) || entry.type !== "llm_request") return null;
  return isRecord(entry.llmRequest) ? entry.llmRequest : null;
}

/** Один тул снимка; без имени — null (нечего показывать в diff). */
function toolOf(raw: unknown): HarnessToolView | null {
  if (!isRecord(raw) || typeof raw.name !== "string" || raw.name.length === 0) return null;
  const description = typeof raw.description === "string" ? raw.description : "";
  const params = typeof raw.parametersSha256 === "string" ? raw.parametersSha256 : null;
  return {
    name: raw.name,
    description,
    descriptionClipped: raw.descriptionClipped === true,
    paramsSha256: params,
    paramsChars: typeof raw.parametersChars === "number" ? raw.parametersChars : 0,
  };
}

/**
 * HarnessView из снимка `LlmRequestSnapshot` (или из любого JSON-объекта той
 * формы — тип принимаем `unknown`, чтобы вызывающий не приводил запись лога).
 */
export function harnessViewFromSnapshot(snapshot: unknown): HarnessView {
  const snap: Record<string, unknown> = isRecord(snapshot) ? snapshot : {};
  const system = typeof snap.system === "string" ? normalizeText(snap.system) : "";
  const clipped = snap.systemClipped === true;
  const sha =
    typeof snap.systemSha256 === "string" && snap.systemSha256.length > 0
      ? snap.systemSha256
      : sha256Short(system);
  const rawTools = Array.isArray(snap.tools) ? snap.tools : [];
  const tools = normalizeTools(
    rawTools.map(toolOf).filter((tool): tool is HarnessToolView => tool !== null),
  );
  return {
    source: "session",
    system: {
      sha256: sha,
      // `systemChars` — длина ДО обрезки снимком; для старых логов fallback.
      chars: typeof snap.systemChars === "number" ? snap.systemChars : system.length,
      clipped,
      text: system,
    },
    tools,
    blocks: [],
    skills: [],
    memory: null,
    config: null,
    truncated: clipped || snap.truncated === true,
    missing: normalizeMissing(SESSION_MISSING),
  };
}

/**
 * HarnessView из записей журнала: первый `llm_request` побеждает.
 * Нечитаемые строки и записи без снимка молча пропускаются — журнал
 * append-only, и посторонний мусор не должен прятать валидный снимок.
 */
export function harnessViewFromEntries(entries: readonly unknown[]): HarnessView | null {
  for (const entry of entries) {
    const snapshot = snapshotOf(entry);
    if (snapshot) return harnessViewFromSnapshot(snapshot);
  }
  return null;
}

/** HarnessView из текста `session.jsonl` (одна JSON-запись на строку). */
export function harnessViewFromLogText(text: string): HarnessView | null {
  const entries: unknown[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line.trim().length === 0) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // Битый хвост журнала (обрыв записи) не отменяет остальные строки.
    }
  }
  return harnessViewFromEntries(entries);
}

/**
 * HarnessView из файла сессии. I/O-ошибку не глотаем: «нет файла» и «нет
 * снимка» — разные состояния, вызывающий обязан их различить.
 * @param path путь к `session.jsonl`.
 * @returns представление или null, если `llm_request` в журнале нет.
 */
export function readSessionHarnessView(path: string): HarnessView | null {
  return harnessViewFromLogText(readFileSync(path, "utf-8"));
}
