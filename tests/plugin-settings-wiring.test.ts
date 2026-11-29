// Guard волновой проводки настроек плагинов (Wave 2): эффективные значения
// должны доходить до рантайма через менеджер и хук-контекст, а инвалидация —
// сбрасывать кэш стора даже когда mtime файла не изменился.
import { describe, it, expect } from "vitest";
import { mkdtempSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginManager } from "../src/modules/plugins/manager";
import type { AgentPlugin, PluginHookContext } from "../src/modules/types";

const SCHEMA = [{ key: "greeting", type: "string" as const, default: "hello" }];

function makePlugin(): AgentPlugin {
  return { name: "greeter", priority: 1, settingsSchema: SCHEMA };
}

describe("проводка PluginSettingsStore в рантайм", () => {
  it("PluginManager.getSettings отдаёт дефолты, пока файла нет", () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-settings-wiring-"));
    const pm = new PluginManager();
    pm.register({ ...makePlugin(), path: join(dir, "greeter.ts") });

    expect(pm.getSettings("greeter")).toEqual({ greeting: "hello" });
  });

  it("PluginManager.getSettings читает эффективные значения из файла", () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-settings-wiring-"));
    const path = join(dir, "greeter.ts");
    writeFileSync(join(dir, "greeter.settings.json"), JSON.stringify({ greeting: "hola" }));
    const pm = new PluginManager();
    pm.register({ ...makePlugin(), path });

    expect(pm.getSettings("greeter")).toEqual({ greeting: "hola" });
  });

  it("хук плагина читает эффективные настройки из ctx.settings", () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-settings-wiring-"));
    writeFileSync(join(dir, "greeter.settings.json"), JSON.stringify({ greeting: "hola" }));
    let seen: Record<string, unknown> | null = null;
    const pm = new PluginManager();
    pm.register({
      ...makePlugin(),
      path: join(dir, "greeter.ts"),
      onBeforeThink: (ctx: PluginHookContext) => {
        seen = (ctx.settings as { get(name: string): Record<string, unknown> }).get("greeter");
      },
    });

    pm.runOnBeforeThink({ iteration: 1 });

    expect(seen).toEqual({ greeting: "hola" });
  });

  it("invalidateSettings обновляет значения даже при неизменном mtime файла", () => {
    const dir = mkdtempSync(join(tmpdir(), "mma-settings-wiring-"));
    const file = join(dir, "greeter.settings.json");
    writeFileSync(file, JSON.stringify({ greeting: "hola" }));
    // Фиксируем mtime до чтения: иначе субмиллисекундная точность Filesystem
    // даст cache miss и тест проверит не инвалидацию, а mtime.
    const fixed = statSync(file).mtime;
    utimesSync(file, fixed, fixed);
    const pm = new PluginManager();
    pm.register({ ...makePlugin(), path: join(dir, "greeter.ts") });
    expect(pm.getSettings("greeter")).toEqual({ greeting: "hola" });

    writeFileSync(file, JSON.stringify({ greeting: "privet" }));
    utimesSync(file, fixed, fixed);
    expect(pm.getSettings("greeter")).toEqual({ greeting: "hola" });

    pm.invalidateSettings("greeter");
    expect(pm.getSettings("greeter")).toEqual({ greeting: "privet" });
  });
});
