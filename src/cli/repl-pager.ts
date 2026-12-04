/**
 * Интерактивный пейджер вывода команд (`/config`) поверх фронтендового
 * контракта `CommandInput.pager`.
 *
 * Терминал одалживается так же, как у `question`: кадр промпта гасится, ввод
 * включён, клавиши перехватываются ДО строчного редактора (`LineEditor.captureKeys`),
 * поэтому `↑` не уходит в историю, а Enter не отправляет агенту пустую строку.
 * Каждый кадр стирается ANSI-перемещением на своё число строк — история над
 * пейджером не страдает.
 *
 * Без TTY/захвата клавиш (пайп, non-TTY, другой фронтенд) пейджер печатает
 * начальную страницу и возвращается: подпись страницы уже несёт
 * `/config page N`, ждать клавиш нечего.
 */
import { pc } from "../ui/colors";
import { t } from "../i18n/index";
import { LineEditor, type LineInput } from "../ui/line-editor";
import type { CommandPagerRequest } from "./command-context";

/** Декодированный keypress, который читает пейджер. */
export interface PagerKey {
  name?: string;
  ctrl?: boolean;
}

/** Итог клавиши для состояния пейджера. */
export type PagerAction = "none" | "move" | "exit";

/** Навигация по страницам — без ввода-вывода, поэтому тестируется как есть. */
export class PagerState {
  readonly pages: number;
  private current: number;

  constructor(pages: number, initial = 1) {
    this.pages = Math.max(1, Math.floor(pages));
    this.current = clampPage(initial, this.pages);
  }

  get page(): number {
    return this.current;
  }

  /** Применяет клавишу: `move` — перерисовать кадр, `exit` — закрыть. */
  handle(key: PagerKey, str = ""): PagerAction {
    if (key.ctrl && key.name === "c") return "exit";
    switch (key.name) {
      case "up":
      case "pageup":
        return this.step(-1);
      case "down":
      case "pagedown":
        return this.step(1);
      case "home":
        return this.jump(1);
      case "end":
        return this.jump(this.pages);
      case "escape":
      case "return":
      case "enter":
        return "exit";
    }
    if (str === "q" || str === "Q") return "exit";
    return "none";
  }

  private step(delta: number): PagerAction {
    return this.jump(this.current + delta);
  }

  private jump(page: number): PagerAction {
    const next = clampPage(page, this.pages);
    if (next === this.current) return "none";
    this.current = next;
    return "move";
  }
}

/** Часть `LineEditor`, которой владеет пейджер (структурно, для тестов). */
export interface PagerTerminal {
  isFrameSuspended(): boolean;
  isInputEnabled(): boolean;
  setInputEnabled(enabled: boolean): void;
  suspendFrame(): void;
  resumeFrame(): void;
  captureKeys(handler: (str: string, key: unknown) => boolean): () => void;
}

/** Что пейджеру нужно от вывода: сырой кадр и (для fallback) обычные строки. */
export interface PagerOutput {
  writeRaw(text: string): void;
  writeLine(text: string): void;
  clearScreen(): void;
}

/** Хост REPL: редактор, владение вводом и канал. */
export interface PagerHost {
  rl: LineInput;
  inputLocked: boolean;
  output: PagerOutput;
}

/** Интерактивный драйвер: тот же хост + уже найденный TTY-редактор. */
export interface PagerDriverHost extends Omit<PagerHost, "rl"> {
  terminal: PagerTerminal;
}

/** Точка входа из фронтенда: TTY-редактор либо честная первая страница. */
export async function runPager(host: PagerHost, request: CommandPagerRequest): Promise<void> {
  const total = Math.max(1, Math.floor(request.pages));
  const start = clampPage(request.initial ?? 1, total);
  const terminal =
    host.rl instanceof LineEditor && process.stdin.isTTY === true
      ? (host.rl as PagerTerminal)
      : null;
  if (!terminal || total <= 1) {
    request.render(start, host.output);
    return;
  }
  await drivePager({ ...host, terminal }, request);
}

/** Клавиатурный цикл пейджера: рисует кадр, листает, возвращает промпт. */
export async function drivePager(
  host: PagerDriverHost,
  request: CommandPagerRequest,
): Promise<void> {
  const state = new PagerState(request.pages, request.initial ?? 1);
  const term = host.terminal;
  const wasSuspended = term.isFrameSuspended();
  const wasEnabled = term.isInputEnabled();
  let drawn = 0;

  const paint = (): void => {
    const lines: string[] = [];
    request.render(state.page, {
      writeLine: (text) => lines.push(text),
      clearScreen: () => {},
    });
    lines.push(pc.dim(t("config.pager_hint")));
    if (drawn > 0) host.output.writeRaw(`\x1b[${drawn}A\r\x1b[J`);
    host.output.writeRaw(`${lines.join("\n")}\n`);
    drawn = lines.length;
  };

  let finish: (() => void) | null = null;
  const closed = new Promise<void>((resolve) => {
    finish = resolve;
  });

  host.inputLocked = true;
  term.setInputEnabled(true);
  term.suspendFrame();
  paint();
  const release = term.captureKeys((str, raw) => {
    const action = state.handle(asKey(raw), str);
    if (action === "exit") finish?.();
    else if (action === "move") paint();
    // Пока пейджер открыт, клавиши не должны утекать в буфер/историю.
    return true;
  });
  try {
    await closed;
  } finally {
    release();
    term.setInputEnabled(wasEnabled);
    if (wasSuspended) term.suspendFrame();
    else term.resumeFrame();
    host.inputLocked = false;
  }
}

function asKey(raw: unknown): PagerKey {
  return typeof raw === "object" && raw !== null ? (raw as PagerKey) : {};
}

function clampPage(page: number, pages: number): number {
  return Math.min(Math.max(1, Math.floor(page)), pages);
}
