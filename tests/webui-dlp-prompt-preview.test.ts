// `POST /api/dlp/preview`: реальный DLP-расчёт для промпта из композера.
import { describe, expect, it } from "vitest";
import type { AppConfig } from "../src/config/types";
import { DEFAULT_DATA_POLICY } from "../src/modules/security/data-policy/defaults";
import { createWebUiState } from "../src/modules/webui/state";
import { doFetch, postJson, withServer } from "./helpers/webui-server";

function state(over: Partial<typeof DEFAULT_DATA_POLICY> = {}) {
  const s = createWebUiState();
  s.workspace = "C:\\work\\proj";
  s.config = {
    provider: {
      active: "openai",
      type: "openai-compat",
      baseUrl: "https://api.openai.com/v1",
      entries: [
        { type: "openai-compat", label: "openai", baseUrl: "https://api.openai.com/v1" },
      ],
    },
    security: { dataPolicy: { ...DEFAULT_DATA_POLICY, ...over } },
  } as unknown as AppConfig;
  return s;
}

describe("POST /api/dlp/preview", () => {
  it("возвращает разбор и маскированный текст для активного провайдера", async () => {
    const s = state();
    await withServer(s, async (base) => {
      const { status, json } = await postJson(base, "/api/dlp/preview", {
        text: "mail user@example.com open C:\\work\\proj\\src\\a.ts",
      });
      expect(status).toBe(200);
      expect(json).toMatchObject({
        enabled: true,
        mode: "enforce",
        blocked: false,
        target: { kind: "provider", trusted: false, host: "api.openai.com" },
      });
      expect(json.text).toContain("‹PII›");
      expect(json.text).toContain("src/a.ts");
      expect(JSON.stringify(json)).not.toContain("user@example.com");
      expect(JSON.stringify(json)).not.toContain("C:\\\\work\\\\proj");
      const hits = json.hits as Array<Record<string, unknown>>;
      expect(hits.some((h) => h.dataClass === "pii" && h.action === "redact")).toBe(true);
    });
  });

  it("block-класс отдаёт blocked=true, а не 500", async () => {
    const s = state({ classActions: { pii: "block" } });
    await withServer(s, async (base) => {
      const { status, json } = await postJson(base, "/api/dlp/preview", {
        text: "mail user@example.com",
      });
      expect(status).toBe(200);
      expect(json.blocked).toBe(true);
      expect(json.blockedClasses).toEqual(["pii"]);
      expect(json.text).toBe("mail [BLOCKED]");
    });
  });

  it("локальный провайдер доверенный: путь не маскируется", async () => {
    const s = state();
    const cfg = s.config as unknown as {
      provider: { baseUrl: string; entries: Array<{ baseUrl: string }> };
    };
    cfg.provider.baseUrl = "http://localhost:1234/v1";
    cfg.provider.entries[0].baseUrl = "http://localhost:1234/v1";
    await withServer(s, async (base) => {
      const { json } = await postJson(base, "/api/dlp/preview", {
        text: "open C:\\work\\proj\\src\\a.ts",
      });
      expect(json).toMatchObject({ target: { trusted: true, host: "localhost" } });
      expect(json.text).toBe("open C:\\work\\proj\\src\\a.ts");
      expect((json.classes as Array<Record<string, unknown>>).find((c) => c.dataClass === "path")).toMatchObject({
        enabled: false,
        action: "allow",
      });
    });
  });

  it("битый JSON — 400, пустое тело запроса не роняет сервер", async () => {
    const s = state();
    await withServer(s, async (base) => {
      const bad = await doFetch(`${base}/api/dlp/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{",
      });
      expect(bad.status).toBe(400);
      const empty = await postJson(base, "/api/dlp/preview", {});
      expect(empty.status).toBe(200);
      expect(empty.json.text).toBe("");
    });
  });
});
