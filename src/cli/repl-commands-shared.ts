/**
 * Общие помощники групп slash-команд: отчёт о сохранении настройки, таблица
 * `/config` и статус reasoning.
 *
 * Вынесено из `repl-commands.ts` (правило 6).
 */
import { pc } from "../ui/colors";
import { t } from "../i18n/index";
import { configPageCount, printConfigTable } from "./repl-config-table";
import type { CommandOutput } from "./command-context";
import type { ConfigKeyDef, ConfigSetResult } from "../config/registry";
import type { ReplContext } from "./repl-commands";

/** Отчёт об успешной записи настройки. */
export function reportSaved(ctx: ReplContext, result: ConfigSetResult & { ok: true }): void {
  ctx.output.writeLine(pc.green(t("config.saved", { key: result.key })));
}

/** Хвост таблицы: активная сессия и подсказка по синтаксису (печатается один раз). */
export function configTableTail(ctx: ReplContext): void {
  const meta = ctx.sessionManager?.getActiveMeta();
  if (meta) {
    ctx.output.writeLine(
      pc.dim(
        t("config.session_line", {
          name: meta.name,
          id: meta.id,
          count: String(meta.messageCount),
        }),
      ),
    );
  }
  ctx.output.writeLine(pc.dim(t("config.usage_hint")));
}

/** Одна страница таблицы в произвольный вывод — кадр пейджера или канал. */
export function renderConfigPage(
  ctx: ReplContext,
  out: CommandOutput,
  defs: ConfigKeyDef[] | undefined,
  page: number,
): void {
  printConfigTable(out, (def) => def.get(ctx.config), defs, page);
}

/** Таблица настроек + хвост (формат — в `repl-config-table.ts`). */
export function showConfigTable(ctx: ReplContext, defs?: ConfigKeyDef[], page = 1): void {
  renderConfigPage(ctx, ctx.output, defs, page);
  configTableTail(ctx);
}

/**
 * `/config` без аргументов: больше одной страницы — открываем пейджер
 * (`↑`/`↓`/PageUp/PageDown/Home/End, `q`/Esc/Enter — закрыть), одна — печатаем
 * сразу. Фронтенд без одиночных клавиш печатает первую страницу и возвращает
 * управление; подсказка `/config page N` уже в подписи страницы.
 */
export async function showConfigPager(ctx: ReplContext): Promise<void> {
  const pages = configPageCount();
  if (pages <= 1) {
    showConfigTable(ctx);
    return;
  }
  await ctx.input.pager({
    pages,
    initial: 1,
    render: (page, out) => renderConfigPage(ctx, out, undefined, page),
  });
  configTableTail(ctx);
}

export function printReasoningStatus(ctx: ReplContext): void {
  const display = ctx.config.showReasoning ? t("reasoning.on") : t("reasoning.off");
  const mode = ctx.config.reasoning?.mode ?? "auto";
  const auto = mode === "auto" ? t("reasoning.auto_on") : t("reasoning.auto_off");
  ctx.output.writeLine(t("reasoning.status", { display, level: mode, auto }));
}
