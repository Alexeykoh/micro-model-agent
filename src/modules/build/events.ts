/**
 * События сборки (W-BC3 §7): `build_applied` / `build_rolled_back` в
 * `session.jsonl`. Если активной сессии нет (CLI/boot) — тот же факт уходит
 * в `app.jsonl` через логгер, чтобы сигнал не терялся (INV-BC-8).
 *
 * В событие попадают только метки, revision и fingerprint'ы: значения ключей,
 * содержимое файлов и секреты отсутствуют (INV-BC-6).
 */
import { layerChecksum } from "../../config/profile-resolve";
import type { ConfigProfileLayer } from "../../config/profile-types";
import type { BuildEventLayer, SessionLogEntry } from "../session/log-types";

export type BuildEvent = SessionLogEntry & { type: "build_applied" | "build_rolled_back" };

export interface BuildAppliedData {
  edition: string;
  revision: string;
  previous: string | null;
  layers: BuildEventLayer[];
}

export interface BuildRolledBackData {
  from: string | null;
  to: string | null;
  reason: "manual" | "validation-failed" | "policy-expired";
}

/** Слои для события: id/source/order/fingerprint, без `values`. */
export function buildEventLayers(layers: readonly ConfigProfileLayer[]): BuildEventLayer[] {
  return layers.map((layer) => ({
    id: layer.id,
    source: layer.source,
    order: layer.order,
    fingerprint: layerChecksum(layer),
  }));
}

/** `build_applied`: edition/revision/previous и fingerprint'ы слоёв. */
export function buildAppliedEntry(data: BuildAppliedData): BuildEvent {
  return {
    ts: new Date().toISOString(),
    type: "build_applied",
    source: "core",
    edition: data.edition,
    revision: data.revision,
    previous: data.previous,
    layers: data.layers,
  };
}

/** `build_rolled_back`: от/to и причина (без значений снимка). */
export function buildRolledBackEntry(data: BuildRolledBackData): BuildEvent {
  return {
    ts: new Date().toISOString(),
    type: "build_rolled_back",
    source: "core",
    from: data.from,
    to: data.to,
    reason: data.reason,
  };
}

/** Куда писать: сессия (если активна) или логгер приложения (`app.jsonl`). */
export interface BuildEventSinks {
  session?: { getActive(): unknown; appendLog(entry: SessionLogEntry): void };
  app?: { logStructured(type: string, data: Record<string, unknown>): void };
}

/** Пишет событие в сессию, иначе в `app.jsonl`; возвращает фактический канал. */
export function emitBuildEvent(
  event: BuildEvent,
  sinks: BuildEventSinks,
): "session" | "app" | "none" {
  if (sinks.session?.getActive()) {
    sinks.session.appendLog(event);
    return "session";
  }
  if (sinks.app) {
    const data: Record<string, unknown> = { ...event };
    sinks.app.logStructured(event.type, data);
    return "app";
  }
  return "none";
}
