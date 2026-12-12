/**
 * Переключение сессии для `/resume`: история, контекст агента, план, печать чата.
 *
 * Вынесено из `repl-commands-session.ts` (правило 6: файл >300 строк).
 */
import { pc } from "../ui/colors";
import { t } from "../i18n/index";
import { getMessageText } from "../llm/provider";
import { errMsg } from "../utils";
import type { SessionMeta } from "../modules/session/types";
import type { ReplContext } from "./repl-commands";

/**
 * План не переключился/не очистился (INV-15): сессия остаётся рабочей, но
 * пользователь видит строку, а `session.jsonl` — `module_degraded` с причиной.
 * Один сигнал на один сбой команды.
 */
export function reportPlanFailure(
  ctx: ReplContext,
  operation: "plan.switch_session" | "plan.forget_session",
  err: unknown,
): void {
  const cause = errMsg(err);
  ctx.sessionManager?.appendLog({
    ts: new Date().toISOString(),
    type: "module_degraded",
    content: cause,
    source: "module:execution",
    module: "execution",
    operation,
    errorKind: "degraded",
    cause,
    recoverable: true,
  });
  ctx.output.writeLine(
    t(
      operation === "plan.forget_session"
        ? "session.plan_forget_degraded"
        : "session.plan_switch_degraded",
      { reason: cause },
    ),
  );
}

/**
 * Единое переключение сессии для `/resume <query>` и интерактивного
 * `/resume` без аргументов: история, контекст агента, план, печать чата.
 */
export function switchToSession(ctx: ReplContext, match: SessionMeta): void {
  ctx.sessionManager!.setActive(match.id);
  const history = ctx.sessionManager!.loadHistory();
  ctx.agent.setContext(history);
  // План следует за сессией: трекер переключается на план этой сессии
  // (или пустеет, если у неё плана нет).
  const exec = ctx.agent.getModule<{
    switchSession(id: string | null): void;
    getPlanSummary(): string | null;
  }>("execution");
  let planLine: string | null = null;
  try {
    exec?.switchSession(match.id);
    planLine = exec?.getPlanSummary() ?? null;
  } catch (err) {
    // fail-open: история загружена, план остался как был — с сигналом.
    reportPlanFailure(ctx, "plan.switch_session", err);
  }
  ctx.output.clearScreen();
  ctx.output.writeLine(
    pc.bold(pc.green(t("session.resumed", { name: match.name }))) +
      " " +
      pc.dim(`(${match.id})`) +
      "  —  " +
      match.messageCount +
      " " +
      t("repl.msgs"),
  );
  ctx.output.writeLine(pc.dim("─".repeat(50)));
  if (history.length === 0) {
    ctx.output.writeLine(pc.dim(t("session.no_history")));
  } else {
    ctx.output.writeLine(pc.dim(t("session.chat_history")));
    ctx.output.writeLine("");
    for (const msg of history) {
      if (msg.role === "user") {
        ctx.output.writeLine(pc.cyan(`${t("session.user_label")}:`));
        ctx.output.writeLine(getMessageText(msg.content));
        ctx.output.writeLine("");
      } else if (msg.role === "assistant") {
        ctx.output.writeLine(pc.green(`${t("session.assistant_label")}:`));
        ctx.output.writeLine(getMessageText(msg.content));
        ctx.output.writeLine("");
      }
    }
  }
  ctx.output.writeLine(pc.dim("─".repeat(50)));
  ctx.output.writeLine(pc.dim(`  ${t("session.chat_loaded")}`));
  ctx.output.writeLine(pc.dim(`  ◇ ${planLine ?? t("plan.no_active")}`));
}
