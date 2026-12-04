import { describe, expect, it } from "vitest";
import type { SessionManager } from "../../src/modules/session/index";
import { egressDiagnosticSink } from "../../src/core/bootstrap/egress-sink";
import { createGuard, EgressBlockedError } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { GuardDiagnostic } from "../../src/modules/security/data-policy/types";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";

const ctx: PolicyContext = { baseDir: "C:\\work\\proj", hostname: "DESKTOP-ABC123" };

/** Циклическая структура гарантированно переполняет стек в projectDeep. */
function circular(): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  value.self = value;
  return value;
}

function guard(failClosed: boolean, diags: GuardDiagnostic[]) {
  return createGuard({
    config: { ...DEFAULT_DATA_POLICY, failClosed },
    target: { kind: "api", trusted: false },
    ctx,
    onDiagnostic: (d) => diags.push(d),
  });
}

describe("egress guard diagnostics (INV-15)", () => {
  it("fail-closed оставляет aborted с причиной", () => {
    const diags: GuardDiagnostic[] = [];
    expect(() => guard(true, diags).filterClient(circular())).toThrow(EgressBlockedError);
    expect(diags).toContainEqual(
      expect.objectContaining({
        outcome: "aborted",
        operation: "filterClient",
        cause: expect.any(String),
      }),
    );
  });

  it("fail-open оставляет passed с причиной (не молчит)", () => {
    const diags: GuardDiagnostic[] = [];
    const payload = circular();
    expect(guard(false, diags).filterClient(payload)).toBe(payload);
    expect(diags).toContainEqual(
      expect.objectContaining({
        outcome: "passed",
        operation: "filterClient",
        cause: expect.any(String),
      }),
    );
  });

  it("искажённый плейсхолдер в аргументах тула оставляет след (INV-D5/INV-15)", () => {
    const diags: GuardDiagnostic[] = [];
    const g = guard(false, diags);
    const foreign = "<PATH:deadbeefdeadbeef>";

    expect(g.rehydrateArgs(`open ${foreign}`)).toBe(`open ${foreign}`);
    expect(diags).toContainEqual(
      expect.objectContaining({
        operation: "rehydrateArgs",
        kind: "placeholder-integrity",
        outcome: "passed",
        count: 1,
        cause: expect.stringContaining("<PATH>"),
      }),
    );
    // Один и тот же повреждённый токен не спамит лог каждый ход.
    g.rehydrateArgs(foreign);
    expect(diags.filter((d) => d.kind === "placeholder-integrity")).toHaveLength(1);
  });

  it("sink пишет egress_blocked / egress_degraded в лог сессии", () => {
    const entries: Array<{ type: string; cause?: string }> = [];
    const fake = {
      appendLog: (entry: { type: string; cause?: string }) => entries.push(entry),
    } as unknown as SessionManager;
    const sink = egressDiagnosticSink(fake);
    sink({
      module: "security.data-policy",
      operation: "sanitizeChat",
      kind: "egress",
      outcome: "aborted",
      cause: "boom",
    });
    sink({
      module: "security.data-policy",
      operation: "sanitizeChat",
      kind: "egress",
      outcome: "passed",
      cause: "soft",
    });
    sink({
      module: "security.data-policy",
      operation: "sanitizeChat",
      kind: "egress",
      outcome: "redacted",
    });
    expect(entries.map((e) => e.type)).toEqual(["egress_blocked", "egress_degraded"]);
    expect(entries[0].cause).toBe("boom");
  });
});

/**
 * INV-S4 (спека `2026-10-20-dlp-secret-masking-precision-design.md`): необратимая
 * редакция (секреты) оставляет след в журнале сессии — иначе пользователь видит
 * `[SECRET]` в ответе модели без объяснения. Псевдонимизированные пути/PII
 * обратимы и дают запись на каждый вызов LLM — их журнал не засоряет.
 */
describe("журнал редакции (INV-S4)", () => {
  const sinkWith = () => {
    const entries: Array<{ type: string; content?: string }> = [];
    const fake = {
      appendLog: (entry: { type: string; content?: string }) => entries.push(entry),
    } as unknown as SessionManager;
    return { entries, sink: egressDiagnosticSink(fake) };
  };

  it("секреты оставляют запись с метаданными", () => {
    const { entries, sink } = sinkWith();
    sink({
      module: "security.data-policy",
      operation: "sanitizeChat",
      kind: "egress",
      outcome: "redacted",
      stats: { secret: 2 },
      target: { kind: "provider", trusted: true, host: "localhost" },
      sessionId: "ses_1",
    });
    expect(entries.map((e) => e.type)).toEqual(["egress_redacted"]);
    expect(entries[0].content).toContain("2");
    expect(entries[0].content).toContain("localhost");
  });

  it("псевдонимизированные пути журнал не засоряют", () => {
    const { entries, sink } = sinkWith();
    sink({
      module: "security.data-policy",
      operation: "sanitizeChat",
      kind: "egress",
      outcome: "redacted",
      stats: { path: 5 },
      target: { kind: "provider", trusted: false, host: "api.example.com" },
      sessionId: "ses_1",
    });
    expect(entries).toHaveLength(0);
  });
});
