/**
 * YK84YT: секреты из tool_result не должны попадать на диск даже при
 * `sessionEncryption.enabled=false` (дефолт). DLP чистит egress, но не лог,
 * write-time edition — отдельный слой.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SessionLogger } from "../../src/core/session-logger";
import { SessionManager } from "../../src/modules/session/manager";
import { SessionStore } from "../../src/modules/session/store";

// Собираем Slack-канарею из частей: в исходнике не должно быть похожего на
// настоящий токен литерала (secret scanning блокирует пуш).
const SLACK_CANARY = ["xoxb", "123456789012", "123456789012", "abcdefghijklmnop"].join("-");

const CANARIES = [
  { name: "json api_key", value: "p5kHfN9ziLyqOMI3DhVTBYoebtJjXglE" },
  { name: "JWT", value: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dQw4w9WgXcQ12345" },
  { name: "slack", value: SLACK_CANARY },
  { name: "bearer", value: "sk-abcdefghijklmnopqrstuvwxyz" },
  { name: "DLP id", value: "deadbeefdeadbeef" },
];

describe("at-rest: секреты в session-журнале", () => {
  let root: string;
  let manager: SessionManager;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "mma-log-redact-"));
    const store = new SessionStore(root); // шифрование выключено по умолчанию
    store.init();
    manager = new SessionManager(store, {
      model: "test-model",
      contextWindow: 32768,
      projectDir: root,
    });
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("tool_result не пишет секреты в session.jsonl, tail и history.jsonl", () => {
    manager.create("s");
    const id = manager.getActive()!;
    const slog = new SessionLogger(manager);
    const output = [
      '{"api_key": "p5kHfN9ziLyqOMI3DhVTBYoebtJjXglE"}',
      "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dQw4w9WgXcQ12345",
      SLACK_CANARY,
      "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz",
      "alias <PATH:deadbeefdeadbeef>",
      "[SECURITY BLOCKED] command denied",
    ].join("\n");

    slog.logToolResult(
      { id: "call_1", name: "bash", arguments: { command: "findstr api_key config.json" } },
      { success: false, output, diff: "api_key=p5kHfN9ziLyqOMI3DhVTBYoebtJjXglE" },
      12,
      1,
    );

    for (const file of ["session.jsonl", "session.log.tail", "history.jsonl"]) {
      const raw = readFileSync(join(root, id, file), "utf-8");
      for (const canary of CANARIES) {
        expect(raw, `${file}: ${canary.name}`).not.toContain(canary.value);
      }
      expect(raw).toContain("bash");
      expect(raw).toMatch(/tool_result|"role":"tool"/);
    }
    const journal = readFileSync(join(root, id, "session.jsonl"), "utf-8");
    expect(journal).toContain("[SECURITY BLOCKED]");
  });

  it("system-summary (tool digest) тоже не пишет секрет в директиву", () => {
    manager.create("s");
    const id = manager.getActive()!;
    const slog = new SessionLogger(manager);
    const digest =
      '<system-summary>[Tool: read_file → {"api_key": "p5kHfN9ziLyqOMI3DhVTBYoebtJjXglE"}]</system-summary>';

    slog.logDirective("system_summary", digest, 1);

    for (const file of ["session.jsonl", "session.log.tail"]) {
      const raw = readFileSync(join(root, id, file), "utf-8");
      expect(raw, file).not.toContain("p5kHfN9ziLyqOMI3DhVTBYoebtJjXglE");
      expect(raw).toContain("system-summary");
    }
  });

  it("не вырезает обычные длинные слаги и пути", () => {
    manager.create("s");
    const id = manager.getActive()!;
    const slog = new SessionLogger(manager);
    const plain = "slug: my-long-project-slug-abcdefghijklmnopqrstuvwxyz; path: C:\\work\\proj\\src";

    slog.logToolResult(
      { id: "call_2", name: "list_dir", arguments: { path: "src" } },
      { success: true, output: plain },
      1,
      1,
    );

    expect(readFileSync(join(root, id, "session.jsonl"), "utf-8")).toContain(
      "my-long-project-slug-abcdefghijklmnopqrstuvwxyz",
    );
  });
});
