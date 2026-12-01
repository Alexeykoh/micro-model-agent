import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultOutputBus } from "../../src/output";
import { loadDomainFiles } from "../../src/config/domains";

let dir: string;
let unsub: (() => void) | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mma-config-decrypt-"));
});
afterEach(() => {
  unsub?.();
  unsub = undefined;
  delete process.env.MMA_CONFIG_DIR;
  rmSync(dir, { recursive: true, force: true });
});

/**
 * W6 (INV-15): нерасшифрованный домен раньше возвращался как есть — «секретов
 * не было» и «ключ не прочитан» были неотличимы. Сигнал `config_degraded`
 * с операцией `config.decrypt_domain` обязан оставить след.
 *
 * Ключ шифрования делаем каталогом: `readFileSync` на нём падает, и
 * `ConfigEncryptor.decrypt` бросает — тот же отказ, что битый/нечитаемый ключ.
 */
describe("config domains: нерасшифрованный домен оставляет config_degraded", () => {
  it("эмитит сигнал с операцией и причиной, значения не утекают", () => {
    process.env.MMA_CONFIG_DIR = dir;
    mkdirSync(join(dir, "config"), { recursive: true });
    writeFileSync(join(dir, "config", "core.json"), JSON.stringify({ model: "m" }), "utf8");
    mkdirSync(join(dir, ".encryption-key"));

    const events: Array<Record<string, unknown>> = [];
    unsub = defaultOutputBus.subscribe((ev) => {
      if (ev.data?.signal === "config_degraded") events.push(ev.data);
    });

    const loaded = loadDomainFiles(dir);

    expect(loaded).not.toBeNull();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      signal: "config_degraded",
      source: "module:config",
      operation: "config.decrypt_domain",
      kind: "degraded",
      recoverable: true,
    });
    expect(typeof events[0].cause).toBe("string");
    // Сырое значение конфига в причину не попадает.
    expect(String(events[0].cause)).not.toContain('"model"');
  });
});
