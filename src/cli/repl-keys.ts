/**
 * Спецклавиши REPL: Esc — аборт прогона, Ctrl+V — вставка картинки,
 * Ctrl+O — допечатка деталей последнего действия.
 *
 * Вынесено из `repl.ts` (правило 6). Хост — узкий вид `Repl`: кадр, агент,
 * канал и отложенная картинка из буфера.
 */
import { pc } from "../ui/colors";
import { LineEditor, type LineInput } from "../ui/line-editor";
import { t } from "../i18n/index";
import { printLastAction } from "./repl-last-action";
import type { Agent } from "../core/agent";
import type { OutputChannel } from "../output";

/** Поля `Repl`, нужные спецклавишам. */
export interface ReplKeysHost {
  agentRunning: boolean;
  pendingClipboardImage: string | null;
  rl: LineInput;
  agent: Agent;
  output: OutputChannel;
  /** Без менеджера сессий Ctrl+K отдаётся редактору (kill-to-end). */
  sessionManager?: SessionList;
  /** Без диспетчера строк пикер некуда сабмитить — тоже fallback. */
  lineDispatcher?: { onLine(line: string): void };
}

/** Минимальный вид менеджера сессий для пикера Ctrl+K. */
export interface SessionList {
  list(): { id: string; name: string }[];
  getActive(): string | null | undefined;
}

/** Декодер keypress от LineEditor: поля, которые читает REPL. */
interface SpecialKey {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
}

/** Запись сессии, достаточная для пикера (id + имя). */
export interface PickableSession {
  id: string;
  name: string;
}

/**
 * Находит сессию по запросу пикера: номер из списка, id/префикс или
 * подстрока имени (как `/resume`). Null — нет совпадения.
 */
export function resolveSession(
  list: PickableSession[],
  query: string,
): PickableSession | null {
  const n = Number(query);
  if (Number.isInteger(n) && n >= 1 && n <= list.length) return list[n - 1];
  const q = query.toLowerCase();
  return (
    list.find(
      (s) =>
        s.id === query ||
        s.id.startsWith(query) ||
        s.name.toLowerCase().includes(q),
    ) ?? null
  );
}

/** Текущий текст строки ввода (LineEditor хранит `lines`, readline — `line`). */
function currentLine(rl: LineInput): string {
  const view = rl as { lines?: string[]; line?: string };
  if (Array.isArray(view.lines)) return view.lines.join("\n");
  if (typeof view.line === "string") return view.line;
  return "";
}

/** Вернуть кадр промпта после пикера/сообщения. */
function reprompt(host: ReplKeysHost): void {
  const rl = host.rl as LineInput & { reset?: () => void };
  rl.reset?.();
  rl.prompt();
}

/**
 * Ctrl+K на пустой строке: нумерованный список сессий + выбор через вопрос.
 * Возвращает false, когда пикер неприменим (нет менеджера/диспетчера или
 * строка непуста) — тогда клавишу обрабатывает редактор (kill-to-end).
 */
export function pickSession(host: ReplKeysHost): boolean {
  const sessions = host.sessionManager;
  if (!sessions || !host.lineDispatcher) return false;
  if (currentLine(host.rl).trim() !== "") return false;
  const list = sessions.list();
  if (list.length === 0) {
    host.output.writeLine(t("session.no_sessions_hint"));
    reprompt(host);
    return true;
  }
  const active = sessions.getActive();
  host.output.writeLine(pc.dim(t("session.available")));
  list.forEach((s, i) => {
    const marker = s.id === active ? pc.green("●") : " ";
    host.output.writeLine(pc.dim(` ${marker} ${i + 1}. ${s.id.slice(0, 12)}  ${s.name}`));
  });
  host.rl.question(t("repl.session_pick"), (answer) => {
    const query = answer.trim();
    if (!query) {
      reprompt(host);
      return;
    }
    const match = resolveSession(list, query);
    if (!match) {
      host.output.writeLine(t("session.no_match", { query }));
      reprompt(host);
      return;
    }
    host.lineDispatcher!.onLine(`/resume ${match.id}`);
  });
  return true;
}

/** Спецклавиши: Esc — аборт прогона, Ctrl+K — сессии, Ctrl+V — вставка, Ctrl+O — детали. */
export function handleSpecialKey(host: ReplKeysHost, _str: string, rawKey: unknown): boolean {
  const key = (rawKey ?? {}) as SpecialKey;
  if (key.name === "escape") {
    // Одиночный Esc прерывает ход сразу: двойное окно в 500 мс было
    // неочевидным и хрупким между терминалами (Bun схлопывает быстрый
    // двойной Esc в один keypress, тайминги плавают). Двойной Esc тоже
    // ловится первым нажатием — поведение надмножество старого.
    if (host.agentRunning) {
      host.output.writeLine(pc.yellow(`\n${t("repl.interrupt")}`));
      host.agent.shutdown();
    }
    return true;
  }
  if (key.ctrl && key.name === "k" && !host.agentRunning) {
    // На пустой строке — пикер сессий; на непустой возвращаем false, чтобы
    // редактор сделал свой kill-to-end (обе привязки живут на Ctrl+K).
    if (pickSession(host)) return true;
  }
  if (key.ctrl && key.name === "v" && !host.agentRunning) {
    pasteClipboardImage(host);
    return true;
  }
  if (key.ctrl && key.name === "o" && !host.agentRunning) {
    reprintLastAction(host);
    return true;
  }
  return false;
}

/** Ctrl+O — допечатка полных деталей последнего действия. */
export function reprintLastAction(host: ReplKeysHost): void {
  printLastAction(host.output);
  if (host.rl instanceof LineEditor) {
    host.rl.reset();
    host.rl.prompt();
  }
}

/** Вставка картинки из буфера обмена (Ctrl+V). */
export async function pasteClipboardImage(host: ReplKeysHost): Promise<void> {
  try {
    const { readClipboardDataUrl, dataUrlSizeKb } = await import("./clipboard-image");
    const dataUrl = await readClipboardDataUrl();
    if (dataUrl) {
      host.pendingClipboardImage = dataUrl;
      host.output.writeLine(
        pc.green(
          `\n${t("image.attached", { source: "clipboard", size: `${dataUrlSizeKb(dataUrl)} KB` })}`,
        ),
      );
    } else {
      host.output.writeLine(pc.yellow(`\n${t("image.clipboard_empty")}`));
    }
    if (host.rl instanceof LineEditor) host.rl.reset();
    host.rl.prompt();
  } catch {
    // Чтение буфера не удалось — игнорим, пусть терминал вставит текст штатно.
  }
}
