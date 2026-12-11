// Web UI process API: list/live tail/kill for background bash processes.
// The point of the guard is session isolation: a process of another session must
// be indistinguishable from a missing one (same 404), and the list must only
// carry the caller's session.
import { describe, it, expect, afterEach } from "vitest";
import { tmpdir } from "os";
import { processRegistry } from "../src/modules/processes";
import { createWebUiState } from "../src/modules/webui/state";
import { withServer, doFetch, postJson } from "./helpers/webui-server";

const SESSION = "ses_proc_api_test";
const OTHER = "ses_proc_api_other";
const started: string[] = [];

/** Кросс-платформенная долгоживущая команда (не завершится за время теста). */
function longCommand(): string {
  return `"${process.execPath}" -e "setTimeout(function(){}, 4000)"`;
}

function start(command: string, session: string, cwd: string = process.cwd()): string {
  const entry = processRegistry.start(command, cwd, session, { force: true });
  started.push(entry.id);
  return entry.id;
}

async function waitForLog(id: string, needle: string, timeoutMs = 4000): Promise<string> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    const log = processRegistry.getLog(id);
    if (log.includes(needle)) return log;
    await new Promise((r) => setTimeout(r, 25));
  }
  return processRegistry.getLog(id);
}

afterEach(() => {
  for (const id of started.splice(0)) processRegistry.remove(id);
});

describe("webui process api", () => {
  it("rejects a request without a session", async () => {
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const res = await doFetch(base + "/api/processes");
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "session_required" });
    });
  });

  it("lists processes of the project workspace with their sessionId on /all", async () => {
    const id = start(longCommand(), SESSION);
    const otherId = start(longCommand(), OTHER);
    const outsideId = start(longCommand(), OTHER, tmpdir());
    const s = createWebUiState();
    s.workspace = process.cwd();
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/processes/all`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        processes: Array<{ id: string; sessionId?: string; running: boolean }>;
      };
      const mine = body.processes.find((p) => p.id === id);
      const theirs = body.processes.find((p) => p.id === otherId);
      expect(mine?.sessionId).toBe(SESSION);
      expect(theirs?.sessionId).toBe(OTHER);
      expect(mine?.running).toBe(true);
      expect(theirs?.running).toBe(true);
      // Процесс с cwd вне workspace проекта в «все» больше не попадает.
      expect(body.processes.find((p) => p.id === outsideId)).toBeUndefined();
    });
  });

  it("scopes /all to one session when ?session= is given", async () => {
    const id = start(longCommand(), SESSION);
    const otherId = start(longCommand(), OTHER);
    const s = createWebUiState();
    s.workspace = process.cwd();
    await withServer(s, async (base) => {
      const res = await doFetch(`${base}/api/processes/all?session=${SESSION}`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as { processes: Array<{ id: string }> };
      const ids = body.processes.map((p) => p.id);
      expect(ids).toContain(id);
      expect(ids).not.toContain(otherId);
    });
  });

  it("lists only the caller's session and returns live output", async () => {
    const id = start(longCommand(), SESSION);
    const otherId = start(longCommand(), OTHER);
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const list = await doFetch(base + "/api/processes?session=" + SESSION);
      expect(list.status).toBe(200);
      const body = (await list.json()) as { processes: Array<{ id: string }> };
      const ids = body.processes.map((p) => p.id);
      expect(ids).toContain(id);
      expect(ids).not.toContain(otherId);

      const one = await doFetch(
        base + "/api/process?id=" + encodeURIComponent(id) + "&session=" + SESSION,
      );
      expect(one.status).toBe(200);
      const view = (await one.json()) as { process: { id: string; running: boolean } };
      expect(view.process.id).toBe(id);
      expect(view.process.running).toBe(true);
    });
  });

  it("lists newest first and carries start/end timestamps", async () => {
    const older = start(longCommand(), SESSION);
    await new Promise((r) => setTimeout(r, 15));
    const newer = start(longCommand(), SESSION);
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const res = await doFetch(base + "/api/processes?session=" + SESSION);
      expect(res.status).toBe(200);
      const body = (await res.json()) as {
        processes: Array<{
          id: string;
          startedAt: string;
          endedAt: string | null;
          durationMs: number;
          running: boolean;
        }>;
      };
      const ids = body.processes.map((p) => p.id);
      expect(ids.indexOf(newer)).toBeLessThan(ids.indexOf(older));
      const newest = body.processes.find((p) => p.id === newer);
      expect(newest?.running).toBe(true);
      expect(newest?.endedAt).toBeNull();
      expect(newest?.durationMs).toBeGreaterThanOrEqual(0);
      expect(Date.parse(newest?.startedAt ?? "")).toBeGreaterThan(0);
    });
  });

  it("returns the buffered output of a finished process", async () => {
    const id = start("echo process-output-line", SESSION);
    await waitForLog(id, "process-output-line");
    // Дожидаемся close, иначе статус ещё running.
    await processRegistry.waitForExit(id, 3000);
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const res = await doFetch(
        base + "/api/process?id=" + encodeURIComponent(id) + "&session=" + SESSION + "&tail=10",
      );
      expect(res.status).toBe(200);
      const view = (await res.json()) as {
        process: {
          log: string;
          running: boolean;
          status: string;
          exitCode: number | null;
          endedAt: string | null;
          durationMs: number;
        };
      };
      expect(view.process.log).toContain("process-output-line");
      expect(view.process.running).toBe(false);
      expect(view.process.status).toBe("exited");
      expect(view.process.exitCode).toBe(0);
      expect(view.process.endedAt).toBeTruthy();
      expect(view.process.durationMs).toBeGreaterThanOrEqual(0);
    });
  });

  it("hides another session's process behind the same 404", async () => {
    const otherId = start(longCommand(), OTHER);
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const res = await doFetch(
        base + "/api/process?id=" + encodeURIComponent(otherId) + "&session=" + SESSION,
      );
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "process_not_found" });
    });
  });

  it("kills a running process inside its session only", async () => {
    const id = start(longCommand(), SESSION);
    const s = createWebUiState();
    await withServer(s, async (base) => {
      const wrong = await postJson(base, "/api/process/kill", { id, session: OTHER });
      expect(wrong.status).toBe(404);

      const ok = await postJson(base, "/api/process/kill", { id, session: SESSION });
      expect(ok.status).toBe(200);
      const view = ok.json as { process: { status: string; running: boolean } };
      expect(view.process.status).toBe("killed");
      expect(view.process.running).toBe(false);
      expect(processRegistry.get(id, SESSION)?.status).toBe("killed");
    });
  });
});
