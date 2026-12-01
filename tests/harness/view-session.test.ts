import { describe, expect, it } from "vitest";
import { join } from "node:path";
import {
  harnessViewFromEntries,
  harnessViewFromLogText,
  harnessViewFromSnapshot,
  sha256Short,
  readSessionHarnessView,
} from "../../src/modules/harness";

const FIXTURE = join(import.meta.dir, "fixtures", "session-minimal.jsonl");

describe("harness view: источник session (H18.2)", () => {
  it("берёт первый llm_request из session.jsonl и нормализует поля", () => {
    const view = readSessionHarnessView(FIXTURE);
    expect(view).not.toBeNull();
    if (!view) return;

    expect(view.source).toBe("session");
    // CRLF в снимке → LF в представлении (побайтовая стабильность платформ).
    expect(view.system.text).toBe("[Role] You are MMA.\n[Skills] none");
    expect(view.system.sha256).toBe("0123456789abcdef");
    expect(view.system.chars).toBe(9000);
    expect(view.system.clipped).toBe(true);
    // Обрезка снимком = неполный harness.
    expect(view.truncated).toBe(true);
    // Второй llm_request не подменил первый.
    expect(view.system.text).not.toContain("SECOND");
  });

  it("сортирует тулы по имени и сохраняет корреляторы схем", () => {
    const view = readSessionHarnessView(FIXTURE);
    if (!view) throw new Error("fixture has no llm_request");

    expect(view.tools.map((tool) => tool.name)).toEqual(["bash", "read_file"]);
    expect(view.tools[0]).toMatchObject({
      descriptionClipped: true,
      paramsSha256: "bbbbbbbbbbbbbbbb",
      paramsChars: 240,
    });
    expect(view.tools[1]).toMatchObject({
      description: "Read a file",
      descriptionClipped: false,
      paramsSha256: "aaaaaaaaaaaaaaaa",
    });
  });

  it("честно помечает секции, которых в логе нет", () => {
    const view = readSessionHarnessView(FIXTURE);
    if (!view) throw new Error("fixture has no llm_request");

    expect(view.blocks).toEqual([]);
    expect(view.skills).toEqual([]);
    expect(view.memory).toBeNull();
    expect(view.config).toBeNull();
    expect(view.missing).toEqual(["blocks", "skills", "memory", "config"]);
  });

  it("битые строки журнала не прячут валидный снимок", () => {
    const text = [
      "not json",
      '{"type":"user","content":"hi"}',
      '{"type":"llm_request","llmRequest":{"system":"ok","tools":[]}}',
    ].join("\n");
    const view = harnessViewFromLogText(text);
    expect(view?.system.text).toBe("ok");
  });

  it("без llm_request возвращает null, а не пустой harness", () => {
    expect(harnessViewFromLogText('{"type":"user","content":"hi"}\n')).toBeNull();
    expect(harnessViewFromEntries([])).toBeNull();
  });

  it("первый снимок побеждает при нескольких вызовах", () => {
    const view = harnessViewFromEntries([
      { type: "llm_request", llmRequest: { system: "first", tools: [] } },
      { type: "llm_request", llmRequest: { system: "second", tools: [] } },
    ]);
    expect(view?.system.text).toBe("first");
  });

  it("считает коррелятор, если старый лог его не записал", () => {
    const view = harnessViewFromSnapshot({ system: "abc" });
    expect(view.system.sha256).toBe(sha256Short("abc"));
    expect(view.system.chars).toBe(3);
    expect(view.system.clipped).toBe(false);
    expect(view.truncated).toBe(false);
  });
});
