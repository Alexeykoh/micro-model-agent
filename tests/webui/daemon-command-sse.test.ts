/**
 * daemon `POST /api/command`: SSE-контракт един с локальным web —
 * одна строка вывода = одно `{type:"command", text}`. Раньше daemon слал
 * `lines`, которого клиент (`assets/js/sse.ts`) не читал.
 */
import { describe, expect, it } from "vitest";
import type { ServerResponse } from "node:http";
import { createWebUiState } from "../../src/modules/webui/state";
import type { WebDaemonHost } from "../../src/modules/webui/daemon-contracts";
import { withServer, doFetch } from "../helpers/webui-server";

/** SSE-клиент-приёмник: пишет payload в массив. */
function captureClient(): { res: ServerResponse; events: string[] } {
  const events: string[] = [];
  const res = {
    write(payload: string) {
      events.push(payload);
      return true;
    },
    end() {},
  } as unknown as ServerResponse;
  return { res, events };
}

function parseCommandEvents(events: string[]): Array<Record<string, unknown>> {
  return events
    .map((chunk) =>
      chunk
        .split("\n\n")
        .map((block) => block.trim())
        .filter((block) => block.startsWith("event: command"))
        .map((block) => {
          const data = block.split("\n").find((line) => line.startsWith("data: "));
          return data ? (JSON.parse(data.slice(6)) as Record<string, unknown>) : null;
        })
        .filter((v): v is Record<string, unknown> => v !== null),
    )
    .flat();
}

describe("daemon command SSE", () => {
  it("broadcasts one {type:'command', text} per output line", async () => {
    const s = createWebUiState();
    const host = {
      executeCommand: async () => ({ ok: true, output: ["status: ok", "model: m"] }),
    } as unknown as WebDaemonHost;
    s.daemon = host;
    await withServer(s, async (base) => {
      const { res, events } = captureClient();
      s.clients.add(res);
      const response = await doFetch(`${base}/api/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ line: "/status" }),
      });
      expect(response.status).toBe(200);
      const commands = parseCommandEvents(events);
      expect(commands.map((e) => e.text)).toEqual(["status: ok", "model: m"]);
      expect(commands.every((e) => !("lines" in e))).toBe(true);
    });
  });

  it("falls back to the error text when the command produced no lines", async () => {
    const s = createWebUiState();
    s.daemon = {
      executeCommand: async () => ({ ok: false, output: [], error: "unknown command" }),
    } as unknown as WebDaemonHost;
    await withServer(s, async (base) => {
      const { res, events } = captureClient();
      s.clients.add(res);
      await doFetch(`${base}/api/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ line: "/nope" }),
      });
      expect(parseCommandEvents(events).map((e) => e.text)).toEqual(["unknown command"]);
    });
  });
});
