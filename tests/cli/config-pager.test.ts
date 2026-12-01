import { describe, expect, it } from "bun:test";
import {
  PagerState,
  drivePager,
  runPager,
  type PagerDriverHost,
  type PagerOutput,
  type PagerTerminal,
} from "../../src/cli/repl-pager";
import { configPageCount } from "../../src/cli/repl-config-table";
import { registerConfigCommands } from "../../src/cli/repl-commands-config";
import { DEFAULTS } from "../../src/config/defaults";
import type { CommandOutput, CommandPagerRequest } from "../../src/cli/command-context";
import type { LineInput } from "../../src/ui/line-editor";
import type { ReplContext } from "../../src/cli/repl-commands";

/**
 * Пейджер `/config` (долг `config-pager-keys`): состояние листания, клавиши
 * TTY-цикла и честный fallback без TTY. Реальный терминал тестам не нужен:
 * `drivePager` принимает структурный `PagerTerminal`, `runPager` — хост с
 * `LineInput`.
 */

/** Фейковый TTY-редактор: отдаёт захваченный обработчик и считает lifecycle. */
function makeTerminal(): {
  terminal: PagerTerminal;
  calls: {
    suspended: number;
    resumed: number;
    enabled: boolean[];
    released: boolean;
  };
  feed(str: string, key: unknown): boolean;
} {
  let handler: ((str: string, key: unknown) => boolean) | null = null;
  const calls = {
    suspended: 0,
    resumed: 0,
    enabled: [] as boolean[],
    released: false,
  };
  const terminal: PagerTerminal = {
    isFrameSuspended: () => false,
    isInputEnabled: () => true,
    setInputEnabled: (enabled) => calls.enabled.push(enabled),
    suspendFrame: () => {
      calls.suspended++;
    },
    resumeFrame: () => {
      calls.resumed++;
    },
    captureKeys: (h) => {
      handler = h;
      return () => {
        calls.released = true;
        handler = null;
      };
    },
  };
  return {
    terminal,
    calls,
    feed(str, key) {
      if (!handler) throw new Error("key capture is not installed");
      return handler(str, key);
    },
  };
}

function makeOutput(): PagerOutput & { raw: string[]; lines: string[] } {
  const raw: string[] = [];
  const lines: string[] = [];
  return {
    raw,
    lines,
    writeRaw(text) {
      raw.push(text);
    },
    writeLine(text) {
      lines.push(text);
    },
    clearScreen() {},
  };
}

function request(rendered: number[], pages: number, initial?: number): CommandPagerRequest {
  return {
    pages,
    initial,
    render(page, sink: CommandOutput) {
      rendered.push(page);
      sink.writeLine(`frame ${page}`);
    },
  };
}

describe("PagerState — границы и клавиши", () => {
  it("листает вверх/вниз и не выходит за границы", () => {
    const state = new PagerState(3, 1);
    expect(state.page).toBe(1);
    expect(state.handle({ name: "down" })).toBe("move");
    expect(state.page).toBe(2);
    expect(state.handle({ name: "down" })).toBe("move");
    expect(state.page).toBe(3);
    // Ниже последней — клавиша поглощается, но кадр не перерисовывается.
    expect(state.handle({ name: "down" })).toBe("none");
    expect(state.page).toBe(3);
    expect(state.handle({ name: "up" })).toBe("move");
    expect(state.page).toBe(2);
  });

  it("PageUp/PageDown листают по одной странице", () => {
    const state = new PagerState(4, 2);
    expect(state.handle({ name: "pagedown" })).toBe("move");
    expect(state.page).toBe(3);
    expect(state.handle({ name: "pageup" })).toBe("move");
    expect(state.page).toBe(2);
  });

  it("Home/End прыгают на первую и последнюю страницу", () => {
    const state = new PagerState(6, 3);
    expect(state.handle({ name: "home" })).toBe("move");
    expect(state.page).toBe(1);
    expect(state.handle({ name: "home" })).toBe("none");
    expect(state.handle({ name: "end" })).toBe("move");
    expect(state.page).toBe(6);
    expect(state.handle({ name: "end" })).toBe("none");
  });

  it("q, Esc, Enter и Ctrl+C закрывают пейджер", () => {
    const state = new PagerState(3);
    expect(state.handle({ name: "q" }, "q")).toBe("exit");
    expect(state.handle({ name: "escape" })).toBe("exit");
    expect(state.handle({ name: "return" })).toBe("exit");
    expect(state.handle({ name: "enter" })).toBe("exit");
    expect(state.handle({ name: "c", ctrl: true })).toBe("exit");
    // Неизвестная клавиша не закрывает и не двигает.
    expect(state.handle({ name: "left" })).toBe("none");
    expect(state.handle({ name: "x" }, "x")).toBe("none");
  });

  it("начальная страница зажимается в диапазон", () => {
    expect(new PagerState(3, 99).page).toBe(3);
    expect(new PagerState(3, 0).page).toBe(1);
    expect(new PagerState(0).page).toBe(1);
  });
});

describe("drivePager — клавиатурный цикл и возврат промпта", () => {
  it("перерисовывает кадры по клавишам и возвращает ввод по q", async () => {
    const fake = makeTerminal();
    const output = makeOutput();
    const host: PagerDriverHost = { terminal: fake.terminal, inputLocked: false, output };
    const rendered: number[] = [];

    const done = drivePager(host, request(rendered, 3));
    expect(rendered).toEqual([1]);
    expect(host.inputLocked).toBe(true);
    expect(fake.calls.suspended).toBe(1);

    fake.feed("", { name: "down" });
    fake.feed("", { name: "pagedown" });
    fake.feed("", { name: "down" }); // граница: кадр не перерисовывается
    fake.feed("", { name: "home" });
    expect(rendered).toEqual([1, 2, 3, 1]);

    // Каждый кадр пишется сырыми ANSI-строками с подписью страницы;
    // перед перерисовкой добавляется стирание прошлого кадра.
    expect(output.raw.filter((chunk) => chunk.includes("frame")).length).toBe(4);
    expect(output.raw.length).toBe(7);

    fake.feed("q", { name: "q" });
    await done;

    expect(fake.calls.released).toBe(true);
    expect(fake.calls.resumed).toBe(1);
    expect(fake.calls.enabled).toEqual([true, true]);
    expect(host.inputLocked).toBe(false);
  });

  it("Esc и Enter тоже закрывают, не отправляя пустую строку", async () => {
    for (const key of [{ name: "escape" }, { name: "return" }]) {
      const fake = makeTerminal();
      const host: PagerDriverHost = {
        terminal: fake.terminal,
        inputLocked: false,
        output: makeOutput(),
      };
      const rendered: number[] = [];
      const done = drivePager(host, request(rendered, 2));
      expect(fake.feed("", key)).toBe(true); // клавиша поглощена пейджером
      await done;
      expect(host.inputLocked).toBe(false);
      expect(fake.calls.resumed).toBe(1);
      // Никакого submit: строк в канал пейджера не уходит.
      expect(rendered).toEqual([1]);
    }
  });

  it("PageUp/PageDown и Home/End работают в живом цикле", async () => {
    const fake = makeTerminal();
    const host: PagerDriverHost = {
      terminal: fake.terminal,
      inputLocked: false,
      output: makeOutput(),
    };
    const rendered: number[] = [];
    const done = drivePager(host, request(rendered, 5, 3));
    expect(rendered).toEqual([3]);
    fake.feed("", { name: "pagedown" });
    fake.feed("", { name: "end" });
    fake.feed("", { name: "pageup" });
    fake.feed("", { name: "home" });
    fake.feed("", { name: "escape" });
    await done;
    expect(rendered).toEqual([3, 4, 5, 4, 1]);
  });
});

describe("runPager — fallback без TTY", () => {
  it("печатает начальную страницу и не ждёт клавиш", async () => {
    const output = makeOutput();
    const rendered: number[] = [];
    // Построчный LineInput (пайп/non-TTY) не имеет captureKeys.
    const rl = {} as unknown as LineInput;

    await runPager({ rl, inputLocked: false, output }, request(rendered, 6, 2));

    expect(rendered).toEqual([2]);
    expect(output.raw).toEqual([]);
    expect(output.lines).toEqual(["frame 2"]);
  });

  it("даже при одной странице просто рендерит её", async () => {
    const output = makeOutput();
    const rendered: number[] = [];
    await runPager({ rl: {} as unknown as LineInput, inputLocked: false, output }, request(rendered, 1));
    expect(rendered).toEqual([1]);
  });
});

describe("/config — команда поверх пейджера", () => {
  function makeCtx() {
    const commands = new Map<string, { action(args: string[]): unknown }>();
    const lines: string[] = [];
    const pagerCalls: CommandPagerRequest[] = [];
    const ctx = {
      config: structuredClone(DEFAULTS),
      output: {
        writeLine: (text: string) => lines.push(text),
        clearScreen: () => {},
      },
      input: {
        pager: async (req: CommandPagerRequest) => {
          pagerCalls.push(req);
        },
      },
      sessionManager: undefined,
      knownModels: () => [],
      registerCommand(cmd: { name: string; action(args: string[]): unknown }) {
        commands.set(cmd.name, cmd);
      },
    } as unknown as ReplContext;
    registerConfigCommands(ctx);
    return { commands, lines, pagerCalls };
  }

  it("без аргументов открывает пейджер на всех страницах", async () => {
    const { commands, pagerCalls } = makeCtx();
    await commands.get("config")?.action([]);
    expect(pagerCalls).toHaveLength(1);
    expect(pagerCalls[0].pages).toBe(configPageCount());
    expect(pagerCalls[0].initial).toBe(1);

    // Первая страница несёт подпись с переходом на следующую.
    const frame: string[] = [];
    pagerCalls[0].render(1, { writeLine: (t) => frame.push(t), clearScreen() {} });
    expect(frame.some((line) => line.includes("/config page 2"))).toBe(true);
  });

  it("/config page N остаётся прямой страницей без пейджера", async () => {
    const { commands, lines, pagerCalls } = makeCtx();
    const pages = configPageCount();
    await commands.get("config")?.action(["page", "2"]);
    expect(pagerCalls).toHaveLength(0);
    expect(lines.some((line) => line.includes("2") && line.includes(String(pages)))).toBe(true);
  });

  it("/config <key> печатает значение и не открывает пейджер", async () => {
    const { commands, lines, pagerCalls } = makeCtx();
    await commands.get("config")?.action(["model"]);
    expect(pagerCalls).toHaveLength(0);
    expect(lines).toEqual([`model = ${DEFAULTS.model}`]);
  });

  it("/config page с нечисловым аргументом отвечает ошибкой", async () => {
    const { commands, lines, pagerCalls } = makeCtx();
    await commands.get("config")?.action(["page", "abc"]);
    expect(pagerCalls).toHaveLength(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/Page must be a positive number|Номер страницы должен быть положительным/);
  });
});
