/**
 * Удаление сессии в сервисе — единая очистка (`96OZ1W`): слот пула, envelopes,
 * субагенты, скиллы, план, задачи (usage), таймеры. Все три DELETE-пути идут
 * через `cleanupSession`, поэтому проверяем и её, и живой HTTP-путь.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ExecutionModule } from "../../src/modules/execution/module";
import type { SkillsModule } from "../../src/modules/skills/module";
import { cleanupSession } from "../../src/modules/service/session-cleanup";
import { createServiceState } from "../../src/modules/service/state";
import { startAgentService } from "../../src/modules/service/module";
import { httpJson } from "./http-client";
import { cleanupServiceDir, makeServiceDeps, tempServiceDir } from "./harness";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) cleanupServiceDir(dir);
});

describe("cleanupSession", () => {
  it("чистит субагентов, скиллы, план, задачи и таймеры сессии", () => {
    const dir = tempServiceDir();
    dirs.push(dir);
    const state = createServiceState(makeServiceDeps({ dir }));
    const id = state.deps.sessionManager!.create("to-delete").id;
    const other = state.deps.sessionManager!.create("keep").id;

    const subagentSpy = vi.spyOn(state.subagentRuns, "forgetSession");
    const skillsSpy = vi.fn();
    const execSpy = vi.fn();
    state.deps.skills = { dropSession: skillsSpy } as unknown as SkillsModule;
    state.deps.execModule = { forgetSession: execSpy } as unknown as ExecutionModule;

    const task = state.tasks.create({ sessionId: id, mode: "job", input: "hi" });
    state.tasks.recordIdempotency("t", "p", "key", "hash", task.jobId);
    const keep = state.tasks.create({ sessionId: other, mode: "job", input: "keep" });

    const questionTimer = setTimeout(() => {}, 60_000);
    state.pendingQuestions.set("q1", { resolve: () => {}, sessionId: id, timer: questionTimer });
    const detachedTimer = setTimeout(() => {}, 60_000);
    state.detachedTimers.set(id, detachedTimer);

    cleanupSession(state, id);

    expect(subagentSpy).toHaveBeenCalledWith(id);
    expect(skillsSpy).toHaveBeenCalledWith(id);
    expect(execSpy).toHaveBeenCalledWith(id);
    expect(state.tasks.listForSession(id)).toEqual([]);
    expect(state.tasks.checkIdempotency("t", "p", "key", "hash")).toEqual({ kind: "miss" });
    expect(state.tasks.listForSession(other).map((t) => t.jobId)).toEqual([keep.jobId]);
    expect(state.pendingQuestions.size).toBe(0);
    expect(state.detachedTimers.size).toBe(0);
    state.pruneTimer?.unref?.();
    clearTimeout(state.pruneTimer);
  });

  it("идемпотентен: повторный вызов не бросает", () => {
    const dir = tempServiceDir();
    dirs.push(dir);
    const state = createServiceState(makeServiceDeps({ dir }));
    const id = state.deps.sessionManager!.create("gone").id;
    cleanupSession(state, id);
    expect(() => cleanupSession(state, id)).not.toThrow();
    clearTimeout(state.pruneTimer);
  });
});

describe("/v1/host/sessions DELETE", () => {
  it("идёт через единую очистку (skills.dropSession вызывается)", async () => {
    const dir = tempServiceDir();
    dirs.push(dir);
    const deps = makeServiceDeps({ dir });
    const skillsSpy = vi.fn();
    deps.skills = { dropSession: skillsSpy } as unknown as SkillsModule;
    const handle = startAgentService(deps);
    try {
      const created = await httpJson(`${await handle.url}/v1/host/sessions`, {
        method: "POST",
        json: {},
      });
      const id = created.json.id as string;
      const del = await httpJson(`${await handle.url}/v1/host/sessions/${id}`, { method: "DELETE" });
      expect(del.status).toBe(204);
      expect(skillsSpy).toHaveBeenCalledWith(id);
    } finally {
      handle.stop();
    }
  });
});
