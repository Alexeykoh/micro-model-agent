// Мост «скиллы изменились» → SSE-событие `skills` (веб-индикатор в композере).
//
// Полезная нагрузка — только безопасный вид `{name, kind}` и `sessionId`:
// тело скилла и абсолютный путь наружу не уходят (SSE не проходит через
// egress-фильтр). При по-сессионном режиме событие помечено сессией, и клиент
// показывает его только в соответствующей вкладке; без sessionId — легаси-
// глобальное событие для всех вкладок.
import type { ServerResponse } from "node:http";
import { broadcast, type SseTransport } from "./state";
import type { WebSkillsModule } from "./state-contracts";

/** Безопасный вид загруженного скила для SSE-пэйлоада. */
export interface SkillEventView {
  name: string;
  kind: "builtin" | "global" | "project";
}

/** Снимок загруженного набора для SSE (в greeting и на изменении). */
export function skillsEventPayload(
  skills: WebSkillsModule | undefined,
  sessionId?: string,
  loadedOverride?: SkillEventView[],
): {
  type: "skills";
  ts: number;
  skills: SkillEventView[];
  sessionId?: string;
} {
  const loaded =
    loadedOverride ??
    (skills?.getLoaded() ?? []).map((s) => ({
      name: s.name,
      kind: (s.kind ?? "global") as SkillEventView["kind"],
    }));
  return {
    type: "skills",
    ts: Date.now(),
    skills: loaded,
    ...(sessionId ? { sessionId } : {}),
  };
}

/** Приветствие SSE: легаси-снимок + по одному снимку на живую сессию. */
export function writeSkillsGreeting(
  res: ServerResponse,
  skills: WebSkillsModule,
  sessions: Array<{ id: string }>,
): void {
  res.write(`event: skills\ndata: ${JSON.stringify(skillsEventPayload(skills))}\n\n`);
  for (const meta of sessions) {
    const loaded = skills.getSessionLoaded?.(meta.id) ?? [];
    if (loaded.length === 0) continue;
    res.write(
      `event: skills\ndata: ${JSON.stringify(skillsEventPayload(skills, meta.id, loaded))}\n\n`,
    );
  }
}

/** Подписать `mma web` на изменения загруженного набора; возвращает отписку. */
export function installSkillsEvents(
  state: SseTransport,
  skills: WebSkillsModule | undefined,
): () => void {
  if (!skills) return () => {};
  if (skills.onSessionChange) {
    return skills.onSessionChange((ref) => {
      broadcast(skillsEventPayload(skills, ref.sessionId, ref.loaded), state);
    });
  }
  if (!skills.onChange) return () => {};
  return skills.onChange(() => {
    broadcast(skillsEventPayload(skills), state);
  });
}
