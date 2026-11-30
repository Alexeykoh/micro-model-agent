// Генерация/улучшение AGENTS.md: один прогон агента со строгим allowlist без bash.
import { join } from "path";
import type { ReplContext } from "../../cli/repl-commands";
import type { PreflightResult } from "../providers/preflight";
import { preflightFromConfig } from "../providers/preflight";
import { runInitTurn } from "./init-run";
import { t } from "../../i18n/index";
import { pc } from "../../ui/colors";

/** Опции генерации AGENTS.md. */
export interface RunInitOptions {
  /** Шов для тестов: подмена проверки провайдера. */
  preflight?: () => Promise<PreflightResult>;
}

/**
 * Терминальный адаптер онбординга: TTY-гейт, локализация и OutputChannel.
 * Ограничения тулов и записи задаются общим движком `init-run`.
 */
export async function runInit(ctx: ReplContext, opts: RunInitOptions = {}): Promise<boolean> {
  if (ctx.toolCtx.onboarding) {
    ctx.output.writeLine(pc.yellow(t("onboarding.already")));
    return false;
  }

  if (process.stdout.isTTY !== true) {
    ctx.output.writeLine(pc.yellow(t("onboarding.non_interactive")), "stderr");
    return false;
  }

  const check = opts.preflight ?? (() => preflightFromConfig(ctx));

  const pre = await check();
  if (!pre.ok) {
    ctx.output.writeLine(pc.yellow(t("repl.init_unavailable", { reason: pre.reason })));
    ctx.output.writeLine(t("repl.meet_unavailable_hint"));
    return false;
  }

  await runInitTurn(
    { agent: ctx.agent, toolCtx: ctx.toolCtx, baseDir: ctx.baseDir },
    t("repl.init_start_prompt", { dir: join(ctx.baseDir, "AGENTS.md") }),
    (input) => ctx.runAgent(input),
  );
  return true;
}
