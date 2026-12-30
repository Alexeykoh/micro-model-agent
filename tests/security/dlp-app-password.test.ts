/**
 * DLP: пароль приложений Apple/iCloud (`xxxx-xxxx-xxxx-xxxx`) — 16 строчных
 * букв без цифр. Раньше не срабатывали ни `looksSecret` (нужны цифра и буква),
 * ни ключевые слова (в русском тексте нет `password=`), поэтому секрет уходил
 * как есть. Гвард: предпросмотр и egress маскируют формат, обычный текст — нет.
 */
import { describe, expect, it } from "vitest";
import { createGuard } from "../../src/modules/security/data-policy/guard";
import { DEFAULT_DATA_POLICY } from "../../src/modules/security/data-policy/defaults";
import { previewPromptText } from "../../src/modules/security/data-policy/preview";
import type { PolicyContext } from "../../src/modules/security/data-policy/context";
import type { DataPolicyConfig } from "../../src/modules/security/data-policy/types";

const ctx: PolicyContext = {
  baseDir: "C:\\work\\proj",
  home: "C:\\Users\\alex",
  hostname: "DESKTOP-ABC123",
  username: "alex",
  env: { USERNAME: "alex", COMPUTERNAME: "DESKTOP-ABC123" },
  workspaceRoots: [],
};

const cfg: DataPolicyConfig = { ...DEFAULT_DATA_POLICY, pseudonymize: false };
const external = { kind: "provider" as const, trusted: false, host: "opencode.ai" };
const APP_PASSWORD = "cntb-xkqv-mfwz-djsg";

function outbound(text: string): string {
  const guard = createGuard({
    config: cfg,
    target: external,
    ctx,
  });
  const r = guard.sanitizeChat([{ role: "user", content: text }]);
  return JSON.stringify(r.messages);
}

describe("DLP: пароль приложений iCloud", () => {
  it("предпросмотр ловит секрет в русском промпте без key=value", () => {
    const text =
      "ты можешь помочь настроить? у меня есть пароль приложений для icloud - " +
      APP_PASSWORD +
      " Почта уже введена. Доделай.";
    const p = previewPromptText(text, cfg, external, ctx);
    expect(p.changed).toBe(true);
    expect(p.total).toBe(1);
    expect(p.text).not.toContain(APP_PASSWORD);
    expect(p.hits[0]).toMatchObject({ dataClass: "secret", action: "redact" });
  });

  it("egress маскирует значение целиком, не трогая соседний текст", () => {
    const src = `пароль приложений icloud: ${APP_PASSWORD} (сохрани)`;
    const out = outbound(src);
    expect(out).not.toContain(APP_PASSWORD);
    expect(out).toContain("пароль приложений icloud:");
    expect(out).toContain("(сохрани)");
  });

  it("ловит секрет и в кавычках, и отдельным токеном", () => {
    for (const src of [`"${APP_PASSWORD}"`, `ключ ${APP_PASSWORD}.`]) {
      expect(outbound(src)).not.toContain(APP_PASSWORD);
    }
  });

  it("benign-контроль: обычный текст, UUID и даты не маскируются", () => {
    const benign =
      "hello world, answer is 42; 2026-11-02T10:00:00.000Z; " +
      "id 550e8400-e29b-41d4-a716-446655440000; visit https://example.com/docs";
    expect(outbound(benign)).toContain("hello world, answer is 42");
    expect(outbound(benign)).toContain("550e8400-e29b-41d4-a716-446655440000");
  });
});
