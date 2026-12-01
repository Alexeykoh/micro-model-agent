// Источник `session`: `HarnessView` из записей `session.jsonl` (H18.2, спека
// docs/specs/2026-12-01-harness-inspect-design.md §4.1–4.3).
//
// Чистая функция: записи передаёт CLI (`SessionManager.loadSessionLogWithStatus`),
// здесь нет FS. Авторитетен ПОСЛЕДНИЙ `llm_request`; для старых логов без него —
// fallback на последнее `system`-событие и `tool_defs`. Клип снимка раскрывается
// только `system`-событием с совпавшим sha256. Ничего не синтезируем.
import {
  normalizeConfig,
  normalizeText,
  normalizeTools,
  normalizeWarnings,
  sha256Short,
} from "./view";
import type { HarnessConfigInput } from "./view";
import {
  HARNESS_SCHEMA,
  type HarnessParams,
  type HarnessTool,
  type HarnessView,
  type HarnessWarning,
} from "./types";
import {
  contextBefore,
  entryTs,
  envInfo,
  findLastSnapshot,
  findSystemEvent,
  hasSubagentAfter,
  isRecord,
  numOf,
  strOf,
} from "./session-read";
import type { ContextInfo, EnvInfo, LocatedSnapshot } from "./session-read";

/** Мета сессии — структурное подмножество `SessionMeta` (без импорта модуля). */
export interface HarnessSessionMeta {
  id: string;
  name?: string;
  model?: string;
  contextWindow?: number;
}

/** Тул из `SnapshotTool`; без имени — null. */
function snapshotTool(raw: unknown): HarnessTool | null {
  if (!isRecord(raw)) return null;
  const name = strOf(raw.name);
  if (!name) return null;
  return {
    name,
    ...(typeof raw.description === "string" ? { description: raw.description } : {}),
    ...(raw.descriptionClipped === true ? { descriptionClipped: true } : {}),
    ...(strOf(raw.parametersSha256)
      ? { parametersSha256: strOf(raw.parametersSha256) }
      : {}),
    ...(numOf(raw.parametersChars) !== undefined
      ? { parametersChars: numOf(raw.parametersChars) }
      : {}),
  };
}

/** Параметры вызова из снимка (`SnapshotParams` + model/stream). */
function paramsOf(snapshot: Record<string, unknown>): HarnessParams | undefined {
  const params = isRecord(snapshot.params) ? snapshot.params : {};
  const out: HarnessParams = {
    ...(strOf(snapshot.model) ? { model: strOf(snapshot.model) } : {}),
    ...(typeof snapshot.stream === "boolean" ? { stream: snapshot.stream } : {}),
    ...(numOf(params.maxTokens) !== undefined
      ? { maxTokens: numOf(params.maxTokens) }
      : {}),
    ...(numOf(params.temperature) !== undefined
      ? { temperature: numOf(params.temperature) }
      : {}),
    ...(strOf(params.reasoning) ? { reasoning: strOf(params.reasoning) } : {}),
    ...(strOf(params.toolChoice) ? { toolChoice: strOf(params.toolChoice) } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Срез конфига сессии: meta + session_start + context (partial, §3.1). */
function sessionConfig(
  meta: HarnessSessionMeta,
  env: EnvInfo,
  context: ContextInfo,
  snapshotModel?: string,
): HarnessConfigInput | undefined {
  const model = meta.model ?? env.model ?? snapshotModel;
  const contextWindow = meta.contextWindow ?? env.contextWindow ?? context.window;
  const config: HarnessConfigInput = {
    ...(env.provider !== undefined ? { provider: env.provider } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(contextWindow !== undefined ? { contextWindow } : {}),
  };
  return Object.keys(config).length > 0 ? normalizeConfig(config) : undefined;
}

/** Общие предупреждения: skills/memory в session.jsonl не пишутся (§7.7). */
function unloggedSections(): HarnessWarning[] {
  return [{ code: "skills_not_logged" }, { code: "memory_not_logged" }];
}

/**
 * `HarnessView` из последнего `llm_request` (§4.1–4.3).
 * @param meta мета сессии (id/name/model/contextWindow).
 * @param entries записи `session.jsonl` в порядке файла.
 * @returns представление или null, если в логе нет ни снимка, ни `system`-события.
 */
export function buildHarnessViewFromSession(
  meta: HarnessSessionMeta,
  entries: readonly unknown[],
): HarnessView | null {
  const located = findLastSnapshot(entries);
  const env = envInfo(entries);
  if (located) return fromSnapshot(meta, entries, located, env);
  return fromFallback(meta, entries, env);
}

function fromSnapshot(
  meta: HarnessSessionMeta,
  entries: readonly unknown[],
  located: LocatedSnapshot,
  env: EnvInfo,
): HarnessView {
  const { snapshot, index } = located;
  const context = contextBefore(entries, index);
  const snapshotSystem = typeof snapshot.system === "string" ? snapshot.system : "";
  const snapshotSha = strOf(snapshot.systemSha256) ?? sha256Short(normalizeText(snapshotSystem));
  const snapshotClipped = snapshot.systemClipped === true;
  const warnings: HarnessWarning[] = [];

  // §4.3: полный текст при клипе — только из system-события с ТЕМ ЖЕ sha256.
  let text: string | undefined;
  let clipped = snapshotClipped;
  if (!snapshotClipped) {
    text = normalizeText(snapshotSystem);
  } else {
    const full = findSystemEvent(entries, index);
    if (full && full.sha256 === snapshotSha) {
      text = normalizeText(full.content);
      clipped = false;
    } else {
      warnings.push({ code: "system_clipped" });
    }
  }

  if (context.blocks === null) warnings.push({ code: "no_blocks" });
  if (hasSubagentAfter(entries, index)) warnings.push({ code: "request_may_be_subagent" });
  warnings.push(...unloggedSections());

  const config = sessionConfig(meta, env, context, strOf(snapshot.model));
  const coverage: HarnessView["coverage"] = {
    system: "full",
    blocks: context.blocks === null ? "none" : "full",
    tools: Array.isArray(snapshot.tools) ? "full" : "none",
    skills: "none",
    memory: "none",
    config: config === undefined ? "none" : "partial",
  };
  const rawTools = Array.isArray(snapshot.tools) ? snapshot.tools : [];
  const tools = normalizeTools(
    rawTools.map(snapshotTool).filter((tool): tool is HarnessTool => tool !== null),
  );
  const params = paramsOf(snapshot);

  return {
    schema: HARNESS_SCHEMA,
    source: {
      kind: "session",
      sessionId: meta.id,
      ...(meta.name !== undefined ? { name: meta.name } : {}),
      ...(strOf(snapshot.requestId) ? { requestId: strOf(snapshot.requestId) } : {}),
      ts: strOf(snapshot.ts) ?? entryTs(entries[index]) ?? "",
      ...(env.provider !== undefined ? { provider: env.provider } : {}),
    },
    coverage,
    system: {
      sha256: snapshotSha,
      chars: numOf(snapshot.systemChars) ?? snapshotSystem.length,
      ...(text !== undefined ? { text } : {}),
      clipped,
      ...(context.tokens !== undefined ? { tokens: context.tokens } : {}),
      ...(context.budget !== undefined ? { budget: context.budget } : {}),
      blocks: context.blocks,
    },
    tools,
    ...(params !== undefined ? { params } : {}),
    ...(config !== undefined ? { config } : {}),
    warnings: normalizeWarnings(warnings),
  };
}

function fromFallback(
  meta: HarnessSessionMeta,
  entries: readonly unknown[],
  env: EnvInfo,
): HarnessView | null {
  const system = findSystemEvent(entries, entries.length);
  if (!system) return null;
  const context = contextBefore(entries, entries.length);
  const warnings: HarnessWarning[] = [{ code: "no_llm_request" }];
  if (context.blocks === null) warnings.push({ code: "no_blocks" });
  warnings.push(...unloggedSections());

  // §4.3: tools только именами из последнего tool_defs, параметров нет.
  let names: string[] | null = null;
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!isRecord(entry) || entry.type !== "tool_defs") continue;
    if (Array.isArray(entry.toolNames)) {
      names = entry.toolNames.filter((name): name is string => typeof name === "string");
    }
    break;
  }
  const tools = normalizeTools((names ?? []).map((name) => ({ name })));
  const config = sessionConfig(meta, env, context);

  return {
    schema: HARNESS_SCHEMA,
    source: {
      kind: "session",
      sessionId: meta.id,
      ...(meta.name !== undefined ? { name: meta.name } : {}),
      ts: system.ts,
      ...(env.provider !== undefined ? { provider: env.provider } : {}),
    },
    coverage: {
      system: "partial",
      blocks: context.blocks === null ? "none" : "full",
      tools: names === null ? "none" : "names",
      skills: "none",
      memory: "none",
      config: config === undefined ? "none" : "partial",
    },
    system: {
      sha256: system.sha256,
      chars: system.chars,
      text: normalizeText(system.content),
      clipped: false,
      ...(context.tokens !== undefined ? { tokens: context.tokens } : {}),
      ...(context.budget !== undefined ? { budget: context.budget } : {}),
      blocks: context.blocks,
    },
    tools,
    ...(config !== undefined ? { config } : {}),
    warnings: normalizeWarnings(warnings),
  };
}
