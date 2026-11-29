// Guard волновой проводки настроек плагинов (Wave 2): эффективные значения
// должны доходить до рантайма через менеджер и хук-контекст, а инвалидация —
// сбрасывать кэш стора даже когда mtime файла не изменился.
import { afterEach, describe, it, expect } from "vitest";
import { mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PluginManager } from "../src/modules/plugins/manager";
import type { AgentPlugin, PluginHookContext } from "../src/modules/types";

const SCHEMA = [{ key: "greeting", type: "string" as const, default: "hello" }];
const dirs: string[] = [];

function tmp(): string {
  const dir = mkdtempSync(join(tmpdir(), "mma-settings-wiring-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function makePlugin(): AgentPlugin {
  return { name: "greeter", priority: 1, settingsSchema: SCHEMA };
}

/** Пишет файл настроек и фиксирует mtime, чтобы кэш не сработал сам. */
function writeSettings(dir: string, name: string, value: string, fixed?: Date): Date {
  const file = join(dir, `${name}.settings.json`);
  writeFileSync(file, JSON.stringify({ greeting: value }));
  const mtime = fixed ?? statSync(file).mtime;
  utimesSync(file, mtime, mtime);
  return mtime;
}

describe("проводка PluginSettingsStore в рантайм", () => {
  it("PluginManager.getSettings отдаёт дефолты, пока файла нет", () => {
    const pm = new PluginManager();
    pm.register({ ...makePlugin(), path: join(tmp(), "greeter.ts") });

    expect(pm.getSettings("greeter")).toEqual({ greeting: "hello" });
  });

  it("PluginManager.getSettings читает эффективные значения из файла", () => {
    const dir = tmp();
    writeSettings(dir, "greeter", "hola");
    const pm = new PluginManager();
    pm.register({ ...makePlugin(), path: join(dir, "greeter.ts") });

    expect(pm.getSettings("greeter")).toEqual({ greeting: "hola" });
  });

  it("хук плагина читает эффективные настройки из ctx.settings", () => {
    const dir = tmp();
    writeSettings(dir, "greeter", "hola");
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

  it("вызывающий может подменить ctx.settings", () => {
    const dir = tmp();
    writeSettings(dir, "greeter", "hola");
    let seen: Record<string, unknown> | null = null;
    const pm = new PluginManager();
    pm.register({
      ...makePlugin(),
      path: join(dir, "greeter.ts"),
      onBeforeThink: (ctx: PluginHookContext) => {
        seen = (ctx.settings as { get(name: string): Record<string, unknown> }).get("greeter");
      },
    });
    const custom = { get: () => ({ greeting: "custom" }) };

    pm.runOnBeforeThink({ settings: custom, iteration: 1 });

    expect(seen).toEqual({ greeting: "custom" });
  });

  it("invalidateSettings обновляет значения даже при неизменном mtime файла", () => {
    const dir = tmp();
    const fixed = writeSettings(dir, "greeter", "hola");
    const pm = new PluginManager();
    pm.register({ ...makePlugin(), path: join(dir, "greeter.ts") });
    expect(pm.getSettings("greeter")).toEqual({ greeting: "hola" });

    writeSettings(dir, "greeter", "privet", fixed);
    expect(pm.getSettings("greeter")).toEqual({ greeting: "hola" });

    pm.invalidateSettings("greeter");
    expect(pm.getSettings("greeter")).toEqual({ greeting: "privet" });
  });

  it("adopt нового инстанса в раннере сбрасывает кэш настроек", () => {
    const first = tmp();
    const second = tmp();
    const fixed = writeSettings(first, "greeter", "one");
    writeSettings(second, "greeter", "two", fixed);
    const main = new PluginManager();
    const runner = new PluginManager();
    runner.shareGateWith(main);
    main.register({ ...makePlugin(), version: "1.0.0", path: join(first, "greeter.ts") });
    expect(main.getSettings("greeter")).toEqual({ greeting: "one" });
    expect(runner.getSettings("greeter")).toEqual({ greeting: "one" });

    main.register({ ...makePlugin(), version: "2.0.0", path: join(second, "greeter.ts") });

    expect(runner.getSettings("greeter")).toEqual({ greeting: "two" });
  });

  it("invalidateSettings доходит до менеджеров, делящих гейт", () => {
    const dir = tmp();
    const fixed = writeSettings(dir, "greeter", "one");
    const main = new PluginManager();
    const runner = new PluginManager();
    runner.shareGateWith(main);
    main.register({ ...makePlugin(), path: join(dir, "greeter.ts") });
    expect(main.getSettings("greeter")).toEqual({ greeting: "one" });
    expect(runner.getSettings("greeter")).toEqual({ greeting: "one" });

    writeSettings(dir, "greeter", "two", fixed);
    main.invalidateSettings("greeter");

    expect(main.getSettings("greeter")).toEqual({ greeting: "two" });
    expect(runner.getSettings("greeter")).toEqual({ greeting: "two" });
  });

  it("возвращённые настройки не делятся между вызовами по ссылке", () => {
    const dir = tmp();
    writeSettings(dir, "greeter", "hola");
    const pm = new PluginManager();
    pm.register({ ...makePlugin(), path: join(dir, "greeter.ts") });

    const first = pm.getSettings("greeter");
    first.greeting = "mutated";

    expect(pm.getSettings("greeter")).toEqual({ greeting: "hola" });
  });
});
