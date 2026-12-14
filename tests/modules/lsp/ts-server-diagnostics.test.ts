import { describe, expect, it } from "vitest";
import { FakeLspServer, parseWire, spawnOf } from "../../helpers/fake-lsp-server";
import { LspConnection } from "../../../src/modules/lsp/connection";

describe("TypeScript tsserverRequest diagnostics", () => {
  it("uses synchronous tsserver diagnostics when TLS advertises the command", async () => {
    const commands: string[] = [];
    const server = new FakeLspServer({
      requests: {
        initialize: {
          capabilities: {
            executeCommandProvider: { commands: ["typescript.tsserverRequest"] },
          },
        },
        "workspace/executeCommand": (params) => {
          const p = params as { command: string; arguments?: unknown[] };
          expect(p.command).toBe("typescript.tsserverRequest");
          const cmd = String(p.arguments?.[0]);
          commands.push(cmd);
          return {
            success: true,
            body:
              cmd === "semanticDiagnosticsSync"
                ? [
                    {
                      start: { line: 2, offset: 14 },
                      end: { line: 2, offset: 15 },
                      text: "Type 'string' is not assignable to type 'number'.",
                      code: 2322,
                      category: "error",
                    },
                  ]
                : [],
          };
        },
      },
    });
    const conn = new LspConnection("typescript", "/repo", { command: "fake", args: [] }, {
      spawn: spawnOf(server),
      resolveLaunch: (config) => ({ command: config.command, args: config.args ?? [] }),
    });
    await conn.open();
    const uri = conn.syncDocument("/repo/src/a.ts", "export const x: number = 'a';\n");
    const diagnostics = await conn.diagnosticsFor(uri, 500);
    expect(commands).toEqual(["syntacticDiagnosticsSync", "semanticDiagnosticsSync"]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics?.[0]).toMatchObject({
      severity: 1,
      code: 2322,
      message: "Type 'string' is not assignable to type 'number'.",
      range: {
        start: { line: 1, character: 13 },
        end: { line: 1, character: 14 },
      },
    });
    expect(conn.lastUnverified()).toBe(false);
    // Синхронный вердикт: никаких push-ожиданий/таймаутов.
    const wire = parseWire(server.written);
    expect(wire.filter((m) => m.method === "workspace/executeCommand").length).toBe(2);
    await conn.shutdown();
  });
});
