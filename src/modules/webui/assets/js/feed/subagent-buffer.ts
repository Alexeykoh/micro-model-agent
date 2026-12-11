// Клиентские буферы прогонов субагентов: дедуп по `seq`, мета, LRU, статусы.
// Вынесено из `feed/subagent.ts` (правило 6), чтобы вид и поток событий не
// разрастались в один файл.
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";
import { formatMs, fmtTokens } from "../format.js";
import { formatDuration } from "../duration.js";
import { toolState, type FaceState } from "../loader.js";

const MAX_RUNS = 40;
export const MAX_EVENTS = 1000;

/** Буфер прогона: метаданные, wire-события и последний `seq`. */
export interface RunBuf {
  meta: Dict;
  events: Dict[];
  seq: number;
  /** Принятые `seq` для O(1)-дедупа (events может быть полон). */
  seqs: Set<number>;
}

/** Буферы по runId (общие для вкладок; кап — LRU по вставке). */
const runs = new Map<string, RunBuf>();

/** Сброс буферов (тесты/новый документ): иначе id прогона переживает страницу. */
export function resetSubagentBuffers(): void {
  runs.clear();
}

/** Буфер прогона (создаётся лениво). */
export function buf(runId: string): RunBuf {
  let b = runs.get(runId);
  if (!b) {
    b = { meta: {}, events: [], seq: 0, seqs: new Set<number>() };
    runs.set(runId, b);
    while (runs.size > MAX_RUNS) {
      const first = runs.keys().next();
      if (first.done) break;
      runs.delete(first.value);
    }
  }
  return b;
}

/** Собирает мету из событий (start/end важнее промежуточных kind). */
export function metaFor(events: Dict[], fallback: Dict): Dict {
  const start = events.find((e) => e.kind === "start");
  const end = [...events].reverse().find((e) => e.kind === "end");
  const meta = { ...(start || {}), ...(fallback || {}), ...(end || {}) };
  // SSE `start` несёт `at`, REST-снапшот — `startedAt`. Нормализуем только
  // если снимка нет: fallback имеет приоритет (иначе расхождение часов
  // перезаписало бы достоверное время из REST).
  if (typeof meta.startedAt !== "number" && typeof start?.at === "number") {
    meta.startedAt = start.at;
  }
  return meta;
}

/** Принимает живое SSE-событие; false — дубль/мусор (не рендерим). */
export function mergeEvent(d: Dict): boolean {
  if (!d || typeof d.runId !== "string") return false;
  const b = buf(d.runId);
  // Новый `start` — новый прогон под тем же id (reconnect/re-run): чистим хвост,
  // иначе повторный seq 1 считался бы дублем и строка не оживала.
  if (d.kind === "start") {
    b.events = [];
    b.seqs.clear();
    b.seq = 0;
  }
  const seq = Number(d.seq || 0);
  if (seq > 0 && b.seqs.has(seq)) return false;
  // Terminal (end) принимаем даже после капа: финальный статус прогона
  // важнее, чем тысячная строка транскрипта.
  const terminal = d.kind === "end";
  if (b.events.length >= MAX_EVENTS && !terminal) return false;
  b.events.push(d);
  if (seq > 0) b.seqs.add(seq);
  b.seq = Math.max(b.seq, seq);
  b.meta = metaFor(b.events, { ...b.meta, ...d });
  if (d.kind === "context") {
    // Последний замер важнее start/end, которые metaFor берёт только из крайних.
    b.meta.context = { used: Number(d.used) || 0, limit: Number(d.limit) || 0 };
  }
  if (d.kind === "start" && !b.meta.parentSessionId && d.sessionId) {
    // fallback для усечённых событий: сессия-владелец = адресат SSE
    b.meta.parentSessionId = d.sessionId;
  }
  return true;
}

/** Мержит снимок REST в буфер (по `seq`, без дублей). Возвращает runId. */
export function mergeSnapshot(snap: Dict): string {
  const id = String(snap.runId || "");
  if (!id) return "";
  const b = buf(id);
  const known = new Set(b.events.map((e) => Number(e.seq || 0)));
  for (const ev of Array.isArray(snap.events) ? snap.events : []) {
    const seq = Number(ev.seq || 0);
    if (!known.has(seq)) {
      b.events.push(ev);
      known.add(seq);
    }
  }
  b.events.sort((a, c) => Number(a.seq || 0) - Number(c.seq || 0));
  b.seqs = new Set(b.events.map((e) => Number(e.seq || 0)).filter((n) => n > 0));
  b.meta = metaFor(b.events, { ...b.meta, ...snap });
  return id;
}

/** Прогоны сессии, известные клиенту (для чипов), старые первыми. */
export function sessionRuns(sessionId: string): Dict[] {
  const out: Dict[] = [];
  for (const b of runs.values()) {
    if (b.meta.parentSessionId === sessionId) out.push(b.meta);
  }
  return out.sort((a, b) => Number(a.startedAt || 0) - Number(b.startedAt || 0));
}

/**
 * Состояние MMART для прогона: статус важнее последнего события, иначе — по
 * последнему событию (текст → type, тул → его категория, ожидание → think).
 */
export function runFaceState(b: RunBuf): FaceState {
  const status = b.meta.status;
  if (status === "done") return "done";
  if (status === "failed") return "error";
  if (status === "interrupted") return "stop";
  for (let i = b.events.length - 1; i >= 0; i--) {
    const ev = b.events[i];
    switch (ev.kind) {
      case "text":
        return "type";
      case "reasoning":
      case "note":
      case "phase":
        return "think";
      case "tool_end":
        return ev.success === false ? "warn" : "think";
      case "tool_start":
        return toolState(String(ev.tool || ""));
      case "start":
        return "think";
      default:
        break;
    }
  }
  return "think";
}

/** Текст статуса в шапке (running показывает секунды от старта). */
export function statusText(meta: Dict, started: number, now = Date.now()): string {
  const status = meta.status || "running";
  if (status === "running") {
    const secs = Math.max(0, Math.round((now - started) / 1000));
    return t("web.subagent.running") + (secs ? " · " + formatDuration(secs * 1000) : "");
  }
  const key =
    status === "done"
      ? "web.subagent.done"
      : status === "interrupted"
        ? "web.subagent.interrupted"
        : "web.subagent.failed";
  return t(key) + (typeof meta.durationMs === "number" ? " · " + formatMs(meta.durationMs) : "");
}

/** Заполнение контекста прогона (used/limit), если сервер его прислал. */
export interface RunContext {
  used: number;
  limit: number;
}

/** Снимок контекста из меты прогона (null — данных ещё нет). */
export function runContext(meta: Dict): RunContext | null {
  const c = meta?.context as Dict | undefined;
  if (!c || typeof c.used !== "number" || typeof c.limit !== "number" || c.limit <= 0) return null;
  return { used: c.used, limit: c.limit };
}

/** Процент заполнения окна (0…100). */
export function contextPercent(c: RunContext): number {
  return Math.max(0, Math.min(100, Math.round((c.used / c.limit) * 100)));
}

/** Шапка вида: `ctx 12.4K / 32.0K · 39%`. */
export function contextText(meta: Dict): string {
  const c = runContext(meta);
  if (!c) return "";
  const used = fmtTokens(c.used);
  const limit = fmtTokens(c.limit);
  return `${t("web.subagent.context", { used, limit })} · ${t("web.subagent.context_pct", { pct: String(contextPercent(c)) })}`;
}

/** Тултип шапки: сколько осталось. */
export function contextLeftText(meta: Dict): string {
  const c = runContext(meta);
  if (!c) return "";
  return t("web.subagent.context_left", { n: fmtTokens(Math.max(0, c.limit - c.used)) });
}

/** Компактная подпись для строки ленты и тултипа сетки. */
export function contextRowText(meta: Dict): string {
  const c = runContext(meta);
  return c ? t("web.subagent.context_row", { pct: String(contextPercent(c)) }) : "";
}
