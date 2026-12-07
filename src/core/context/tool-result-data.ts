/**
 * In-memory шов для `ToolResult.data`: гейтам нужен путь к полной странице,
 * но сам `data` не должен попадать ни в модель, ни в session.jsonl/history.jsonl.
 *
 * Ключ — `sessionId + tool_call_id`: переживает клонирование сообщений при
 * компакции (`pruneStaleToolResults`), не требует расширять контракт `Message`
 * и не даёт двум сессиям `mma serve` подменить улики с одинаковым call id.
 * Хранилище процесса ограничено по размеру — старые записи вытесняются.
 */
export interface ToolResultArtifactData {
  /** Относительный путь сохранённой страницы внутри baseDir. */
  fullPath?: string;
}

const MAX_ENTRIES = 200;
const bySessionAndCall = new Map<string, ToolResultArtifactData>();

/** Ключ с разделителем, которого не бывает в id сессии/вызова. */
function keyOf(sessionId: string | undefined, callId: string | undefined): string | null {
  return callId ? `${sessionId ?? ""}\u0000${callId}` : null;
}

/** Запоминает только путь артефакта (остальной `data` гейтам не нужен). */
export function rememberToolResultData(
  callId: string | undefined,
  data: Record<string, unknown> | undefined,
  sessionId?: string,
): void {
  const key = keyOf(sessionId, callId);
  if (!key || !data || typeof data.fullPath !== "string") return;
  bySessionAndCall.set(key, { fullPath: data.fullPath });
  if (bySessionAndCall.size > MAX_ENTRIES) {
    const oldest = bySessionAndCall.keys().next().value;
    if (oldest !== undefined) bySessionAndCall.delete(oldest);
  }
}

/** Возвращает путь по id вызова; undefined — улики нет (fail-open). */
export function recallToolResultData(
  callId: string | undefined,
  sessionId?: string,
): ToolResultArtifactData | undefined {
  const key = keyOf(sessionId, callId);
  return key ? bySessionAndCall.get(key) : undefined;
}

/** Сброс шва между изолированными прогонами/тестами. */
export function clearToolResultData(): void {
  bySessionAndCall.clear();
}
