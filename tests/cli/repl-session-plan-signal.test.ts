import { describe, it, expect } from "vitest";
import { registerSessionCommands } from "../../src/cli/repl-commands-session";
import type { ReplContext } from "../../src/cli/repl-commands";

type Command = { action(args: string[]): void | Promise<void> };

function makeContext(opts: { switchFails?: boolean; forgetFails?: boolean }) {
  const commands = new Map<string, Command>();
  const logs: Array<Record<string, unknown>> = [];
  const lines: string[] = [];
  const exec = {
    switchSession: () => {
      if (opts.switchFails) throw new Error("switch boom");
    },
    getPlanSummary: () => null,
    forgetSession: () => {
      if (opts.forgetFails) throw new Error("forget boom");
    },
  };
  const ctx = {
    sessionManager: {
      create: () => ({ id: "s-new", name: "fresh" }),
      getActive: () => "s1",
      list: () => [{ id: "s1", name: "old", messageCount: 1, updatedAt: new Date().toISOString() }],
      delete: () => {},
      appendLog: (entry: Record<string, unknown>) => logs.push(entry),
    },
    agent: {
      clearContext: () => {},
      setContext: () => {},
      getModule: () => exec,
    },
    output: {
      writeLine: (line: string) => lines.push(line),
      clearScreen: () => {},
    },
    registerCommand: (cmd: Command & { name: string }) => commands.set(cmd.name, cmd),
  } as unknown as ReplContext;
  registerSessionCommands(ctx);
  return { commands, logs, lines };
}

/**
 * W6 (INV-15): `/new`, `/resume` и `/delete` глушили отказ плана. Теперь отказ —
 * `module_degraded` (`plan.switch_session` / `plan.forget_session`) в сессии плюс
 * видимая пользователю строка через `t()`.
 */
describe("session commands: отказ плана оставляет module_degraded и строку", () => {
  it("/new: один сигнал и видимая строка", () => {
    const { commands, logs, lines } = makeContext({ switchFails: true });
    commands.get("new")!.action([]);

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      type: "module_degraded",
      source: "module:execution",
      module: "execution",
      operation: "plan.switch_session",
      errorKind: "degraded",
      cause: "switch boom",
      recoverable: true,
    });
    expect(lines.join("\n")).toContain("switch boom");
  });

  it("/delete: один сигнал забывания слота и видимая строка", () => {
    const { commands, logs, lines } = makeContext({ forgetFails: true });
    commands.get("delete")!.action(["s1"]);

    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      type: "module_degraded",
      operation: "plan.forget_session",
      cause: "forget boom",
    });
    expect(lines.join("\n")).toContain("forget boom");
  });

  it("успешное переключение не пишет сигнал", () => {
    const { commands, logs } = makeContext({});
    commands.get("new")!.action([]);
    expect(logs).toEqual([]);
  });
});
