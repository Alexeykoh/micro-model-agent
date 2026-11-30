import { describe, it, expect } from "vitest";
import { makeInitHandler } from "../src/modules/webui/chat/init-command";
import { makeHarness } from "./helpers/webui-commands";

function handlerWith(
  harness: ReturnType<typeof makeHarness>,
  submit = async () => ({ ok: true as const, sessionId: "ses_1" }),
) {
  return makeInitHandler(harness.state, {
    submit,
    preflight: async () => ({ ok: true, reason: "ok", ms: 1 }),
  });
}

describe("web /init", () => {
  it("starts one init turn in the active session", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    const calls: Array<{ text: string; opts: unknown }> = [];
    const run = async (text: string, opts: unknown) => {
      calls.push({ text, opts });
      return { ok: true as const, sessionId: "ses_1" };
    };
    const lines: string[] = [];
    await handlerWith(h, run)([], (line) => lines.push(line));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.opts).toMatchObject({ sessionId: "ses_1", init: true });
    expect(calls[0]?.text).toContain("AGENTS.md");
    expect(lines.join("\n")).toContain("AGENTS.md");
  });

  it("refuses when the session is busy", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    h.state.pool.reserve("ses_1");
    const lines: string[] = [];
    let submitted = false;
    await handlerWith(h, async () => {
      submitted = true;
      return { ok: true as const, sessionId: "ses_1" };
    })([], (line) => lines.push(line));
    expect(submitted).toBe(false);
    expect(lines.join("\n")).toMatch(/busy|занят/);
  });

  it("refuses when preflight fails", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    const lines: string[] = [];
    await makeInitHandler(h.state, {
      preflight: async () => ({ ok: false, reason: "no-model", ms: 1 }),
    })([], (line) => lines.push(line));
    expect(lines.join("\n")).toContain("no-model");
  });

  it("refuses when there is no active session", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    h.state.sessionManager = {
      ...h.state.sessionManager!,
      getActive: () => null,
    } as typeof h.state.sessionManager;
    const lines: string[] = [];
    let submitted = false;
    await handlerWith(h, async () => {
      submitted = true;
      return { ok: true as const, sessionId: "ses_1" };
    })([], (line) => lines.push(line));
    expect(submitted).toBe(false);
    expect(lines.join("\n")).toMatch(/no active session|нет активной сессии/);
  });

  it("refuses when workspace is not configured", async () => {
    const h = makeHarness();
    h.state.workspace = undefined;
    const lines: string[] = [];
    let submitted = false;
    await handlerWith(h, async () => {
      submitted = true;
      return { ok: true as const, sessionId: "ses_1" };
    })([], (line) => lines.push(line));
    expect(submitted).toBe(false);
    expect(lines.join("\n")).toMatch(/workspace|рабочая папка/);
  });

  it("refuses when config is unavailable", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    h.state.config = undefined;
    const lines: string[] = [];
    let submitted = false;
    await makeInitHandler(h.state, {
      submit: async () => {
        submitted = true;
        return { ok: true as const, sessionId: "ses_1" };
      },
      preflight: async () => ({ ok: true, reason: "ok", ms: 1 }),
    })([], (line) => lines.push(line));
    expect(submitted).toBe(false);
    expect(lines.join("\n")).toMatch(/config|конфиг/i);
  });

  it("reports failed submit outcome", async () => {
    const h = makeHarness();
    h.state.workspace = "/tmp/ws";
    const lines: string[] = [];
    await handlerWith(h, async () => ({ ok: false as const, status: 500, error: "boom" }))(
      [],
      (line) => lines.push(line),
    );
    expect(lines.join("\n")).toContain("boom");
  });
});
