// Чтение `session.jsonl` для harness-представления (H18.2): поиск снимка,
// `system`-события, `context`-разбивки и окружения без FS и без синтеза полей.
// Вынесено из `view-session.ts`, чтобы файл держался ≤300 строк (правило 6).
import { normalizeBlocks } from "./view";
import type { HarnessBlock } from "./types";

/** Найденный `llm_request` и его позиция в журнале. */
export interface LocatedSnapshot {
  snapshot: Record<string, unknown>;
  index: number;
}

/** Полное `system`-событие: текст и корреляторы (для fallback и клипа). */
export interface SystemEvent {
  content: string;
  chars: number;
  sha256: string;
  ts: string;
  index: number;
}

/** Разбивка `context`: блоки и токены/бюджет. */
export interface ContextInfo {
  blocks: HarnessBlock[] | null;
  tokens?: number;
  budget?: number;
  window?: number;
}

/** Провенанс окружения из `session_start`. */
export interface EnvInfo {
  provider?: string;
  model?: string;
  contextWindow?: number;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function strOf(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

export function numOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function entryTs(entry: unknown): string | undefined {
  return isRecord(entry) ? strOf(entry.ts) : undefined;
}

/** В снимке есть схемы тулов — признак основного вызова агента, а не служебного. */
function hasToolSchemas(snapshot: Record<string, unknown>): boolean {
  return Array.isArray(snapshot.tools) && snapshot.tools.length > 0;
}

/** Полная длина system: у служебных вызовов (заголовок, critic) она мала или нулевая. */
function snapshotSystemChars(snapshot: Record<string, unknown>): number {
  const value = snapshot.systemChars;
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/** Явное назначение вызова из снимка: `agent`, `title`, `critic`, … */
function purposeOf(snapshot: Record<string, unknown>): string | undefined {
  const value = snapshot.purpose;
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/**
 * Снимок основного вызова агента (§4.1).
 *
 * Явный маркер важнее порядка: после основного вызова в лог пишутся служебные
 * (`title`, `critic`, recovery…) с пустым `tools[]` и коротким system, поэтому
 * «последний `llm_request`» показывал бы харнесс служебного вызова. Берём
 * последний снимок с `purpose === "agent"`.
 *
 * Старый лог (до появления `purpose`) деградирует на эвристику: последний
 * запрос со схемами тулов; если тулов нет ни у одного — запрос с самым длинным
 * system; иначе последний. Прогон, где маркера нет ни у одного снимка, ведёт
 * себя ровно как раньше.
 */
// DEBT(harness-main-request-heuristic): маркер purpose добавлен, эвристика —
// только fallback для логов без маркера; строку реестра удаляет основная сессия.
export function findLastSnapshot(entries: readonly unknown[]): LocatedSnapshot | null {
  // 1) Явный маркер: последний `agent` побеждает независимо от позиции и формы.
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!isRecord(entry) || entry.type !== "llm_request" || !isRecord(entry.llmRequest)) continue;
    if (purposeOf(entry.llmRequest) === "agent") return { snapshot: entry.llmRequest, index: i };
  }

  // 2) Старый лог без маркера: прежняя эвристика по форме снимка.
  let fallback: LocatedSnapshot | null = null;
  let longestSystem: LocatedSnapshot | null = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!isRecord(entry) || entry.type !== "llm_request" || !isRecord(entry.llmRequest)) continue;
    const located = { snapshot: entry.llmRequest, index: i };
    fallback ??= located;
    if (hasToolSchemas(entry.llmRequest)) return located;
    if (
      longestSystem === null ||
      snapshotSystemChars(entry.llmRequest) > snapshotSystemChars(longestSystem.snapshot)
    ) {
      longestSystem = located;
    }
  }
  return longestSystem ?? fallback;
}

/** Последнее полное `system`-событие (есть `sha256` и текст), до `before` (эксклюзивно). */
export function findSystemEvent(
  entries: readonly unknown[],
  before: number,
): SystemEvent | null {
  for (let i = Math.min(before, entries.length) - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!isRecord(entry) || entry.type !== "system") continue;
    const content = typeof entry.content === "string" ? entry.content : undefined;
    const sha = strOf(entry.sha256);
    if (content === undefined || !sha) continue;
    return {
      content,
      chars: numOf(entry.chars) ?? content.length,
      sha256: sha,
      ts: strOf(entry.ts) ?? "",
      index: i,
    };
  }
  return null;
}

/** Блоки разбивки из `context.blocks`; пустой/битый массив — null. */
function blocksOf(raw: unknown): HarnessBlock[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const blocks: HarnessBlock[] = [];
  for (const item of raw) {
    if (!isRecord(item) || typeof item.label !== "string") continue;
    blocks.push({
      label: item.label,
      priority: typeof item.priority === "string" ? item.priority : "",
      tokens: numOf(item.tokens) ?? 0,
      included: item.included === true,
    });
  }
  return blocks.length > 0 ? normalizeBlocks(blocks) : null;
}

/**
 * Ближайший предшествующий `context`: блоки — из ближайшего с непустым
 * `blocks` (§4.2), токены/бюджет — из самого последнего (§3.1).
 */
export function contextBefore(entries: readonly unknown[], before: number): ContextInfo {
  let blocks: HarnessBlock[] | null = null;
  let tokens: number | undefined;
  let budget: number | undefined;
  let window: number | undefined;
  let sawAny = false;
  for (let i = Math.min(before, entries.length) - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!isRecord(entry) || entry.type !== "context") continue;
    if (!sawAny) {
      sawAny = true;
      tokens = numOf(entry.systemTokens);
      budget = numOf(entry.systemBudget);
      window = numOf(entry.window);
    }
    if (blocks === null) blocks = blocksOf(entry.blocks);
    if (blocks !== null && sawAny) break;
  }
  return { blocks, tokens, budget, window };
}

/** Провайдер/модель/окно из первой `session_start` (снимок окружения). */
export function envInfo(entries: readonly unknown[]): EnvInfo {
  for (const entry of entries) {
    if (!isRecord(entry) || entry.type !== "session_start") continue;
    const env = isRecord(entry.environment) ? entry.environment : {};
    const provider = isRecord(env.provider) ? env.provider : {};
    return {
      ...(strOf(provider.type) ? { provider: strOf(provider.type) } : {}),
      ...(strOf(provider.model) ? { model: strOf(provider.model) } : {}),
      ...(numOf(provider.contextWindow)
        ? { contextWindow: numOf(provider.contextWindow) }
        : {}),
    };
  }
  return {};
}

/** `requestId` мог оказаться запросом субагента: после него есть `subagent`-событие. */
export function hasSubagentAfter(entries: readonly unknown[], index: number): boolean {
  for (let i = index + 1; i < entries.length; i++) {
    const entry = entries[i];
    if (isRecord(entry) && entry.type === "subagent") return true;
  }
  return false;
}
