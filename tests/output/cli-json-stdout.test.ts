// Guard: `mma -j <подкоманда>` отдаёт в stdout только машинный документ.
//
// Регресс (долг `cli-json-stdout-logs`): `setLogsToStderr(true)` включался ПОСЛЕ
// `program.parse()`, а action подкоманды исполняется уже внутри parse — первая
// INFO/WARN-строка логгера успевала уйти в stdout, и `mma -j ... | jq` падал на
// `Unexpected character '['`. Тест подсовывает битый файл домена: конфиг-лоадер
// штатно эмитит WARN, который обязан оказаться в stderr.
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = process.cwd();

function run(args: string[], configDir: string) {
  return spawnSync(process.execPath, ["run", "src/cli/main.ts", ...args], {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      MMA_CONFIG_DIR: configDir,
      MMA_LSP_OFFLINE: "1",
      NO_COLOR: "1",
    },
    timeout: 90_000,
  });
}

describe("CLI: stdout подкоманды остаётся машинным документом", () => {
  // Подпроцесс bun под полным quality не укладывается в дефолтные 5 с.
  it("`-j config show` при битом домене: JSON в stdout, WARN в stderr", { timeout: 30000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-json-stdout-"));
    try {
      mkdirSync(join(dir, "config"), { recursive: true });
      writeFileSync(join(dir, "config", "core.json"), "{ not json", "utf8");

      const res = run(["-j", "config", "show"], dir);

      expect(res.status, String(res.stderr)).toBe(0);
      const stdout = String(res.stdout ?? "");
      const stderr = String(res.stderr ?? "");
      // stdout — ровно один JSON-документ, без лог-строк перед ним.
      expect(() => JSON.parse(stdout)).not.toThrow();
      expect(stdout).not.toContain("[WARN]");
      // Диагностика не потерялась: WARN ушёл в stderr.
      expect(stderr).toContain("failed to parse");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("`config show` без `-j` тоже держит stdout чистым", { timeout: 30000 }, () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-json-stdout-"));
    try {
      mkdirSync(join(dir, "config"), { recursive: true });
      writeFileSync(join(dir, "config", "core.json"), "{ not json", "utf8");

      const res = run(["config", "show"], dir);

      expect(res.status, String(res.stderr)).toBe(0);
      expect(() => JSON.parse(String(res.stdout ?? ""))).not.toThrow();
      expect(String(res.stderr ?? "")).toContain("failed to parse");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
