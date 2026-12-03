import { afterEach, describe, expect, it } from "vitest";
import { createProviderEgressFactory } from "../../src/modules/security/data-policy/egress-provider";
import { setEgressDiagnosticSink } from "../../src/modules/security/data-policy/egress-provider";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import type { GuardDiagnostic } from "../../src/modules/security/data-policy/types";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";

const ctx: PolicyContext = { baseDir: "C:\\work\\proj", hostname: "DESKTOP-ABC123" };

afterEach(() => {
  setEgressDiagnosticSink(null);
});

describe("DLP INV-D11: карта токенов по сессии", () => {
  const value = "C:\\Users\\alex\\secret.txt"; // вне baseDir → токен, не relative

  function factory() {
    return createProviderEgressFactory({
      getConfig: () => ({ security: { dataPolicy: DEFAULT_DATA_POLICY } }) as never,
      ctx,
    });
  }

  function project(guard: ReturnType<ReturnType<typeof factory>>, text: string): string {
    const msgs = guard?.sanitizeChat([{ role: "user", content: text }]).messages as Array<{
      content: string;
    }>;
    return String(msgs?.[0]?.content ?? "");
  }

  function tokenOf(text: string): string {
    const token = text.match(/<PATH:[0-9a-f]{8,}>/i)?.[0];
    if (!token) throw new Error(`expected path token in ${text}`);
    return token;
  }

  function entry(sessionId?: string, getSessionId?: () => string | undefined) {
    return { type: "openai-compat", baseUrl: "https://api.openai.com/v1", sessionId, getSessionId };
  }

  it("разные сессии одного завода не делят карту", () => {
    const create = factory();
    const a = create(entry("sess-A"));
    const b = create(entry("sess-B"));
    const tokenA = tokenOf(project(a, `open ${value}`));
    const tokenB = tokenOf(project(b, `open ${value}`));

    expect(tokenA).not.toBe(tokenB);
    expect(a?.rehydrateArgs(tokenA)).toBe(value);
    // Чужой токен не должен разрешиться даже в другой сессии того же процесса.
    expect(b?.rehydrateArgs(tokenA)).toBe(tokenA);
  });

  it("форк с тем же sessionId делит карту родителя", () => {
    const create = factory();
    const parent = create(entry("sess-A"));
    const fork = create(entry("sess-A"));
    const token = tokenOf(project(parent, `open ${value}`));

    expect(fork?.rehydrateArgs(token)).toBe(value);
  });

  it("живой getSessionId переключает карту без пересборки guard", () => {
    let current = "sess-A";
    const create = factory();
    const guard = create({ ...entry("sess-A"), getSessionId: () => current });
    const tokenA = tokenOf(project(guard, `open ${value}`));

    current = "sess-B";
    const tokenB = tokenOf(project(guard, `open ${value}`));

    expect(tokenA).not.toBe(tokenB);
    expect(guard?.rehydrateArgs(tokenA)).toBe(tokenA);
    expect(guard?.rehydrateArgs(tokenB)).toBe(value);
  });

  it("число карт ограничено: старые сессии вытесняются", () => {
    const create = factory();
    const first = create(entry("sess-first"));
    const tokenFirst = tokenOf(project(first, `open ${value}`));
    for (let i = 0; i < 100; i++) project(create(entry(`sess-${i}`)), `open C:\\Users\\alex\\f${i}.txt`);

    expect(first?.rehydrateArgs(tokenFirst)).toBe(tokenFirst);
  });
});

describe("маршрутизация egress-диагностики по сессии", () => {
  it("sessionId из записи провайдера доходит до диагностики guard'а", () => {
    const diags: GuardDiagnostic[] = [];
    setEgressDiagnosticSink((d) => diags.push(d));
    const factory = createProviderEgressFactory({
      getConfig: () => ({ security: { dataPolicy: DEFAULT_DATA_POLICY } }) as never,
      ctx,
    });

    const guard = factory({
      type: "openai-compat",
      baseUrl: "https://api.openai.com/v1",
      sessionId: "sess-42",
    });
    expect(guard).toBeDefined();
    guard?.sanitizeChat([{ role: "user", content: "open C:\\work\\proj\\src\\a.ts" }]);

    expect(diags).toHaveLength(1);
    expect(diags[0]).toMatchObject({
      sessionId: "sess-42",
      outcome: "redacted",
      target: { kind: "provider", trusted: false, host: "api.openai.com" },
    });
    expect(diags[0].tokens?.length).toBeGreaterThan(0);
    expect(diags[0].tokens?.every((t) => t.token.startsWith("<") || t.token.startsWith("["))).toBe(true);
  });

  it("без sessionId диагностика не получает чужую сессию", () => {
    const diags: GuardDiagnostic[] = [];
    setEgressDiagnosticSink((d) => diags.push(d));
    const factory = createProviderEgressFactory({
      getConfig: () => ({ security: { dataPolicy: DEFAULT_DATA_POLICY } }) as never,
      ctx,
    });

    factory({ type: "openai-compat", baseUrl: "https://api.openai.com/v1" })?.sanitizeChat([
      { role: "user", content: "open C:\\work\\proj\\src\\a.ts" },
    ]);

    expect(diags[0]?.sessionId).toBeUndefined();
  });
});
