import { describe, it, expect, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import type { ServerResponse } from "node:http";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createWebUiState } from "../../../src/modules/webui/state";
import type { WebDaemonHost } from "../../../src/modules/webui/daemon-contracts";
import { withServer, doFetch, postJson } from "../../helpers/webui-server";

/**
 * Пишущие git-действия вкладки Changes (спека `2026-12-01-web-git-actions`):
 * approval обязателен и одноразовый, busy-гард держит конфликт с ходом агента,
 * пути берутся только из текущего `git status`, discard — только tracked,
 * commit-message валидируется. Каждый тест — на реальном temp-репозитории.
 */

const tmpRoots: string[] = [];

function gitIn(cwd: string, args: string[]): void {
  execFileSync("git", args, { cwd, stdio: "ignore" });
}

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-webui-gitact-"));
  tmpRoots.push(dir);
  gitIn(dir, ["init", "-q"]);
  gitIn(dir, ["config", "user.email", "t@example.com"]);
  gitIn(dir, ["config", "user.name", "t"]);
  writeFileSync(join(dir, "a.txt"), "one\n");
  writeFileSync(join(dir, "b.txt"), "bee\n");
  gitIn(dir, ["add", "a.txt", "b.txt"]);
  gitIn(dir, ["commit", "-q", "-m", "init"]);
  return dir;
}

async function withRepo(
  ws: string,
  check: (base: string, state: ReturnType<typeof createWebUiState>) => Promise<void>,
): Promise<void> {
  const s = createWebUiState();
  s.workspace = ws;
  await withServer(s, (base) => check(base, s));
}

interface Body {
  ok?: boolean;
  error?: string;
  approvalId?: string;
  detail?: string;
  commit?: { hash?: string };
}

async function approve(base: string, body: unknown): Promise<{ status: number; json: Body }> {
  return (await postJson(base, "/api/git/approve", body)) as unknown as {
    status: number;
    json: Body;
  };
}

async function action(base: string, body: unknown): Promise<{ status: number; json: Body }> {
  return (await postJson(base, "/api/git/action", body)) as unknown as {
    status: number;
    json: Body;
  };
}

/** approve → action одним запросом (happy-path helper). */
async function run(base: string, body: Record<string, unknown>): Promise<{ status: number; json: Body }> {
  const a = await approve(base, body);
  if (a.status !== 200 || !a.json.approvalId) return a;
  return action(base, { ...body, approvalId: a.json.approvalId });
}

describe("webui git actions", () => {
  afterEach(() => {
    while (tmpRoots.length) rmSync(tmpRoots.pop()!, { recursive: true, force: true });
  });

  it("refuses an action without approval (403)", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base) => {
      const res = await action(base, { action: "stage", paths: ["a.txt"] });
      expect(res.status).toBe(403);
      expect(res.json.error).toBe("approval_required");
      // Ничего не изменилось: файл всё ещё unstaged.
      const st = execFileSync("git", ["status", "--porcelain"], { cwd: ws }).toString();
      expect(st.trim()).toBe("M a.txt");
    });
  });

  it("approve alone does not mutate; action then stages the file", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base) => {
      const a = await approve(base, { action: "stage", paths: ["a.txt"] });
      expect(a.status).toBe(200);
      expect(typeof a.json.approvalId).toBe("string");
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: ws }).toString().trim()).toBe("M a.txt");
      const done = await action(base, {
        action: "stage",
        paths: ["a.txt"],
        approvalId: a.json.approvalId,
      });
      expect(done.status).toBe(200);
      expect(done.json.ok).toBe(true);
      expect(execFileSync("git", ["status", "--porcelain"], { cwd: ws }).toString().trim()).toBe("M  a.txt");
    });
  });

  it("does not reuse an approval twice", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base) => {
      const a = await approve(base, { action: "stage", paths: ["a.txt"] });
      const id = a.json.approvalId;
      expect((await action(base, { action: "stage", paths: ["a.txt"], approvalId: id })).status).toBe(200);
      const again = await action(base, { action: "stage", paths: ["a.txt"], approvalId: id });
      expect(again.status).toBe(403);
      expect(again.json.error).toBe("approval_required");
    });
  });

  it("rejects an approval minted for a different request", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    writeFileSync(join(ws, "b.txt"), "bee two\n");
    await withRepo(ws, async (base) => {
      const a = await approve(base, { action: "stage", paths: ["a.txt"] });
      const res = await action(base, {
        action: "stage",
        paths: ["b.txt"],
        approvalId: a.json.approvalId,
      });
      expect(res.status).toBe(403);
      expect(res.json.error).toBe("approval_mismatch");
    });
  });

  it("rejects an expired approval", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base, state) => {
      const a = await approve(base, { action: "stage", paths: ["a.txt"] });
      const stored = state.gitApprovals.get(a.json.approvalId!);
      expect(stored).toBeDefined();
      if (stored) stored.expiresAt = Date.now() - 1;
      const res = await action(base, {
        action: "stage",
        paths: ["a.txt"],
        approvalId: a.json.approvalId,
      });
      expect(res.status).toBe(403);
      expect(res.json.error).toBe("approval_expired");
    });
  });

  it("blocks both steps while the agent is busy", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base, state) => {
      const a = await approve(base, { action: "stage", paths: ["a.txt"] });
      state.busy = true;
      const blockedApprove = await approve(base, { action: "stage", paths: ["a.txt"] });
      expect(blockedApprove.status).toBe(409);
      expect(blockedApprove.json.error).toBe("busy");
      const blockedAction = await action(base, {
        action: "stage",
        paths: ["a.txt"],
        approvalId: a.json.approvalId,
      });
      expect(blockedAction.status).toBe(409);
      expect(blockedAction.json.error).toBe("busy");
    });
  });

  it("rejects a second action while one is in flight", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base, state) => {
      const a = await approve(base, { action: "stage", paths: ["a.txt"] });
      state.gitActionInFlight = true;
      const res = await action(base, {
        action: "stage",
        paths: ["a.txt"],
        approvalId: a.json.approvalId,
      });
      expect(res.status).toBe(409);
      expect(res.json.error).toBe("git_action_in_progress");
    });
  });

  it("rejects a path outside the changes list (traversal)", async () => {
    const ws = makeRepo();
    await withRepo(ws, async (base) => {
      for (const path of ["../../etc/passwd", "/etc/passwd", "C:/Windows/win.ini", "nope.txt"]) {
        const res = await approve(base, { action: "stage", paths: [path] });
        expect(res.status, path).toBe(400);
        expect(res.json.error, path).toBe("path_not_in_changes");
      }
    });
  });

  it("refuses a protected path (.env) even if git sees it", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, ".env"), "SECRET=1\n");
    await withRepo(ws, async (base) => {
      const res = await approve(base, { action: "stage", paths: [".env"] });
      expect(res.status).toBe(403);
      expect(res.json.error).toBe("protected_path");
    });
  });

  it("requires a non-empty commit message", async () => {
    const ws = makeRepo();
    await withRepo(ws, async (base) => {
      const res = await approve(base, { action: "commit", paths: [], message: "   " });
      expect(res.status).toBe(400);
      expect(res.json.error).toBe("message_required");
    });
  });

  it("refuses commit with nothing staged", async () => {
    const ws = makeRepo();
    await withRepo(ws, async (base) => {
      const res = await approve(base, { action: "commit", message: "empty" });
      expect(res.status).toBe(409);
      expect(res.json.error).toBe("nothing_staged");
    });
  });

  it("commits staged files and reports the short hash", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base) => {
      expect((await run(base, { action: "stage", paths: ["a.txt"] })).status).toBe(200);
      const done = await run(base, { action: "commit", paths: [], message: "test: stage then commit" });
      expect(done.status).toBe(200);
      expect(done.json.ok).toBe(true);
      const log = execFileSync("git", ["log", "-1", "--pretty=%s"], { cwd: ws }).toString().trim();
      expect(log).toBe("test: stage then commit");
      const hash = done.json.commit;
      expect(hash?.hash).toMatch(/^[0-9a-f]{7,}$/);
    });
  });

  it("discards only tracked modifications", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    writeFileSync(join(ws, "new.txt"), "fresh\n");
    await withRepo(ws, async (base) => {
      const untracked = await approve(base, { action: "discard", paths: ["new.txt"] });
      expect(untracked.status).toBe(409);
      expect(untracked.json.error).toBe("not_discardable");
      const done = await run(base, { action: "discard", paths: ["a.txt"] });
      expect(done.status).toBe(200);
      const restored = readFileSync(join(ws, "a.txt"), "utf-8").replace(/\r\n/g, "\n");
      expect(restored).toBe("one\n");
      expect(readFileSync(join(ws, "new.txt"), "utf-8")).toBe("fresh\n");
    });
  });

  it("fails commit when the index changed after approval", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    writeFileSync(join(ws, "b.txt"), "bee two\n");
    await withRepo(ws, async (base) => {
      expect((await run(base, { action: "stage", paths: ["a.txt"] })).status).toBe(200);
      const a = await approve(base, { action: "commit", paths: [], message: "two files?" });
      // Пока висело подтверждение, в индекс попал второй файл.
      gitIn(ws, ["add", "b.txt"]);
      const res = await action(base, {
        action: "commit",
        paths: [],
        message: "two files?",
        approvalId: a.json.approvalId,
      });
      expect(res.status).toBe(409);
      expect(res.json.error).toBe("stale_changes");
    });
  });

  it("fails action when the tree changed after approval (stale)", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    await withRepo(ws, async (base) => {
      expect((await run(base, { action: "stage", paths: ["a.txt"] })).status).toBe(200);
      const a = await approve(base, { action: "unstage", paths: ["a.txt"] });
      // Пока висело подтверждение, файл ушёл из индекса другим путём.
      gitIn(ws, ["restore", "--staged", "a.txt"]);
      const res = await action(base, {
        action: "unstage",
        paths: ["a.txt"],
        approvalId: a.json.approvalId,
      });
      expect(res.status).toBe(409);
      expect(res.json.error).toBe("not_staged");
    });
  });

  it("rejects unknown action and empty paths", async () => {
    const ws = makeRepo();
    await withRepo(ws, async (base) => {
      const bad = await approve(base, { action: "push", paths: ["a.txt"] });
      expect(bad.status).toBe(400);
      expect(bad.json.error).toBe("bad_action");
      const empty = await approve(base, { action: "stage", paths: [] });
      expect(empty.status).toBe(400);
      expect(empty.json.error).toBe("paths_required");
    });
  });

  it("keeps the read-only diff route without POST", async () => {
    const ws = makeRepo();
    await withRepo(ws, async (base) => {
      const res = await doFetch(`${base}/api/git/changes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(res.status).toBe(405);
    });
  });

  it("broadcasts git SSE only on success and rejects writes in daemon mode", async () => {
    const ws = makeRepo();
    writeFileSync(join(ws, "a.txt"), "two\n");
    const s = createWebUiState();
    s.workspace = ws;
    const chunks: string[] = [];
    s.clients.add({
      write: (chunk: string) => {
        chunks.push(chunk);
        return true;
      },
      end: () => {},
    } as unknown as ServerResponse);

    await withServer(s, async (base) => {
      const a = await approve(base, { action: "stage", paths: ["a.txt"] });
      expect(a.status).toBe(200);
      expect(chunks.some((c) => c.includes("event: git"))).toBe(false);
      const done = await action(base, {
        action: "stage",
        paths: ["a.txt"],
        approvalId: a.json.approvalId,
      });
      expect(done.status).toBe(200);
      const events = chunks.filter((c) => c.includes("event: git"));
      expect(events).toHaveLength(1);
      expect(events[0]).toContain('"action":"stage"');

      // Daemon delegates every /api route: unhandled git writes get an honest 501.
      s.daemon = {} as unknown as WebDaemonHost;
      const denied = [
        await approve(base, { action: "stage", paths: ["a.txt"] }),
        await action(base, { action: "stage", paths: ["a.txt"], approvalId: "none" }),
      ];
      for (const res of denied) {
        expect(res.status).toBe(501);
        expect(res.json.error).toContain("daemon");
      }
    });
  });
});
