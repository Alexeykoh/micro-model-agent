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
}

/** Декодер keypress от LineEditor: поля, которые читает REPL. */
interface SpecialKey {
  name?: string;
  sequence?: string;
  ctrl?: boolean;
}

/** Спецклавиши: Esc — аборт прогона, Ctrl+V — вставка картинки, Ctrl+O — детали. */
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
