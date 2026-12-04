// Проводка источников `live` и `session` для `mma harness` (H18.3).
//
// Вынесено из CLI-команд, чтобы H18.4 (`harness validate`) переиспользовал ту
// же живую сборку: `collectLiveHarness()` возвращает и `HarnessView`, и сырые
// части (`getSystemPromptInfo`, схемы тулов, health скиллов, память) — validate
// проверяет именно их. Команды ничего не пишут: ни `session.jsonl`, ни meta.
import { bootstrap } from "../core/bootstrap";
import type { SystemPromptInfo } from "../core/agent/prompt-info";
import { errMsg } from "../utils/error";
import type { AppConfig } from "../config/types";
import type { SessionManager, SessionMeta } from "../modules/session";
import type { MemoryStore } from "../modules/memory/store";
import {
  buildHarnessViewFromSession,
  buildHarnessViewLive,
  type HarnessParams,
  type HarnessView,
  type LiveHarnessDeps,
  type LiveSkillInput,
  type LiveToolInput,
} from "../modules/harness";

/** Стабильные коды отказа источника (exit 2, спека §6). */
export type HarnessSourceErrorCode = "not_found" | "ambiguous" | "unreadable" | "empty";

/** Источник не разрешён: usage/IO, а не «пустой успешный view». */
export class HarnessSourceError extends Error {
  constructor(
    readonly code: HarnessSourceErrorCode,
    readonly detail: string,
    readonly candidates: readonly string[] = [],
  ) {
    super(detail);
    this.name = "HarnessSourceError";
  }
}

/** Состояние одного файла памяти для `validate` (H18.4). */
export interface LiveMemoryFile {
  name: string;
  bytes: number;
  readable: boolean;
  cause?: string;
}

/** Всё, что живая сборка даёт `show`/`diff` и будущему `validate`. */
export interface LiveHarnessSnapshot {
  view: HarnessView;
  deps: LiveHarnessDeps;
  system: SystemPromptInfo;
  tools: LiveToolInput[];
  skills: LiveSkillInput[];
  skillHealth: { status: "ok" | "degraded" | "failed"; reason?: string };
  preferences: Record<string, string>;
  memoryFiles: LiveMemoryFile[];
  config: AppConfig;
}

/** Параметры вызова из живого конфига: то, что уйдёт на провод. */
function liveParams(config: AppConfig): HarnessParams {
  const mode = config.reasoning?.mode;
  return {
    model: config.model,
    stream: true,
    ...(config.provider.maxCompletionTokens !== undefined
      ? { maxTokens: config.provider.maxCompletionTokens }
      : {}),
    ...(mode !== undefined && mode !== "auto" ? { reasoning: mode } : {}),
  };
}

const MEMORY_FILES = ["conventions", "decisions", "errors", "facts"] as const;

/** Читает файлы памяти, не роняя сборку из-за одного нечитаемого файла. */
function readMemoryFiles(store: MemoryStore): LiveMemoryFile[] {
  return MEMORY_FILES.map((name) => {
    try {
      const text = store.read(name);
      return { name, bytes: Buffer.byteLength(text, "utf8"), readable: true };
    } catch (e) {
      return { name, bytes: 0, readable: false, cause: errMsg(e) };
    }
  });
}

/**
 * Живая сборка харнесса поверх уже поднятого `bootstrap()` (спека §4.4).
 * Только чтение: сессия не создаётся, конфиг не меняется. Вынесено отдельно,
 * чтобы `diff live <id>` поднимал bootstrap один раз.
 */
export async function collectLiveHarnessFrom(
  boot: Awaited<ReturnType<typeof bootstrap>>,
): Promise<LiveHarnessSnapshot> {
  const system = boot.agent.getSystemPromptInfo();
  const executor = boot.toolCtx.toolExecutor;
  const activeTags = executor?.getActiveToolTags() ?? boot.config.tools.defaultTags;
  const tools: LiveToolInput[] = (executor?.getToolDefinitions(activeTags) ?? []).map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  }));
  const skills: LiveSkillInput[] = boot.skillsModule.getAvailable().map((skill) => ({
    name: skill.name,
  }));
  const preferences = boot.memoryStore.getPreferences();
  const memoryFiles = readMemoryFiles(boot.memoryStore);
  const provider = boot.config.provider.type;

  const deps: LiveHarnessDeps = {
    ts: new Date().toISOString(),
    provider,
    system,
    tools,
    skills,
    memory: {
      preferences,
      files: memoryFiles.map((file) => ({ name: file.name, bytes: file.bytes })),
    },
    params: liveParams(boot.config),
    config: {
      provider,
      model: boot.config.model,
      contextWindow: boot.config.contextWindow,
      promptProfile: boot.config.promptProfile,
      defaultTags: boot.config.tools.defaultTags,
    },
  };

  return {
    view: buildHarnessViewLive(deps),
    deps,
    system,
    tools,
    skills,
    skillHealth: boot.skillsModule.health(),
    preferences,
    memoryFiles,
    config: boot.config,
  };
}

/** `mma harness show` без `--session`: что уйдёт модели сейчас. */
export async function collectLiveHarness(): Promise<LiveHarnessSnapshot> {
  return collectLiveHarnessFrom(await bootstrap());
}

/** `HarnessView` текущей сборки. */
export async function loadLiveHarnessView(): Promise<HarnessView> {
  return (await collectLiveHarness()).view;
}

function ambiguous(token: string, candidates: readonly SessionMeta[]): HarnessSourceError {
  return new HarnessSourceError(
    "ambiguous",
    token,
    candidates.map((meta) => meta.id),
  );
}

/**
 * Резолв id как в `mma session export`/`diagnose`: точный id → префикс id →
 * подстрока имени. Отличие одно: два совпадения — отказ с кандидатами, а не
 * молча первый (иначе можно показать харнесс не той сессии, §6).
 */
export function resolveSessionToken(manager: SessionManager, token: string): SessionMeta {
  const exact = manager.get(token);
  if (exact) return exact;

  const sessions = manager.list();
  const byPrefix = sessions.filter((meta) => meta.id.startsWith(token));
  if (byPrefix.length === 1) return byPrefix[0];
  if (byPrefix.length > 1) throw ambiguous(token, byPrefix);

  const needle = token.toLowerCase();
  const byName = sessions.filter((meta) => meta.name.toLowerCase().includes(needle));
  if (byName.length === 1) return byName[0];
  if (byName.length > 1) throw ambiguous(token, byName);
  throw new HarnessSourceError("not_found", token);
}

/** `HarnessView` из `session.jsonl`: что реально ушло в этой сессии. */
export function loadSessionHarnessView(manager: SessionManager, token: string): HarnessView {
  const meta = resolveSessionToken(manager, token);
  const read = manager.loadSessionLogWithStatus(meta.id);
  if (read.status === "unreadable") {
    throw new HarnessSourceError("unreadable", `${meta.id}: ${read.cause}`);
  }
  const entries = read.status === "ok" ? read.value : [];
  const view = buildHarnessViewFromSession(meta, entries);
  if (!view) throw new HarnessSourceError("empty", meta.id);
  return view;
}
