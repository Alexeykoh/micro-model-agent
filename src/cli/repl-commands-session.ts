/**
 * Команды сессий: `/sessions`, `/new`, `/resume`, `/rename`, `/delete`
 * (и `/export` — в `repl-commands-export.ts`).
 *
 * Вынесено из `repl-commands.ts` (правило 6).
 */
import { pc } from "../ui/colors";
import { t } from "../i18n/index";
import { renderTable } from "../ui/table";
import { sessionAge } from "./session-age";
import { registerSessionExportCommands } from "./repl-commands-export";
import { runUndo } from "./undo-command";
import { resolveSession } from "./repl-keys";
import { reportPlanFailure, switchToSession } from "./repl-session-switch";
import type { ReplContext } from "./repl-commands";

export function registerSessionCommands(ctx: ReplContext): void {
  if (!ctx.sessionManager) return;
  registerSessionCoreCommands(ctx);
  registerSessionExportCommands(ctx);
}

function registerSessionCoreCommands(ctx: ReplContext): void {
  ctx.registerCommand({
    name: "sessions",
    description: t("repl.sessions"),
    aliases: ["ls"],
    usage: t("repl.sessions_usage"),
    action: (args: string[]) => {
      if (args[0] === "prune") {
        const dry = args.includes("--dry-run");
        const active = ctx.sessionManager!.getActive();
        const candidates = ctx.sessionManager!.list().filter(
          (s) => s.id !== active && ctx.sessionManager!.isEmptySession(s.id),
        );
        if (candidates.length === 0) {
          ctx.output.writeLine(t("session.prune_empty"));
          return;
        }
        if (!dry) ctx.sessionManager!.pruneEmpty(active ?? undefined);
        ctx.output.writeLine(
          t(dry ? "session.prune_dry" : "session.pruned", { n: candidates.length }),
        );
        for (const s of candidates) {
          ctx.output.writeLine(pc.dim(`   ${s.id}  ${s.name}`));
        }
        return;
      }
      const sessions = ctx.sessionManager!.list();
      const active = ctx.sessionManager!.getActive();
      if (sessions.length === 0) {
        ctx.output.writeLine(t("session.no_sessions_hint"));
        return;
      }
      const rows = sessions.map((s) => [
        s.id === active ? pc.green("●") : "",
        s.id,
        s.name,
        sessionAge(s.updatedAt),
        String(s.messageCount),
      ]);
      for (const line of renderTable(
        [
          t("session.col_active"),
          t("session.col_id"),
          t("session.col_name"),
          t("session.col_updated"),
          t("session.col_msgs"),
        ],
        rows,
      )) {
        ctx.output.writeLine(line);
      }
      ctx.output.writeLine(pc.dim(`\n  ${t("repl.resume_hint")}`));
    },
  });

  ctx.registerCommand({
    name: "new",
    description: t("repl.new"),
    aliases: ["create"],
    usage: t("repl.new_usage"),
    action: (args: string[]) => {
      const name = args.join(" ") || undefined;
      const meta = ctx.sessionManager!.create(name);
      ctx.agent.clearContext();
      // План следует за сессией: новая — без плана, трекер сбрасывается.
      const exec = ctx.agent.getModule<{
        switchSession(id: string | null): void;
        getPlanSummary(): string | null;
      }>("execution");
      try {
        exec?.switchSession(meta.id);
      } catch (err) {
        // fail-open: сессия создана, план остался как был — с сигналом и строкой.
        reportPlanFailure(ctx, "plan.switch_session", err);
      }
      ctx.output.clearScreen();
      ctx.output.writeLine(
        `${t("session.created", { name: meta.name })} (${pc.dim(meta.id)})`,
      );
      ctx.output.writeLine(pc.dim(`  ${t("session.chat_cleared")}\n`));
    },
  });

  ctx.registerCommand({
    name: "resume",
    description: t("repl.resume"),
    aliases: ["switch"],
    usage: t("repl.resume_usage"),
    examples: ["/resume", "/resume my-session"],
    action: async (args: string[]) => {
      const query = args.join("").trim() ? args.join(" ") : "";
      const sessions = ctx.sessionManager!.list();
      if (sessions.length === 0) {
        ctx.output.writeLine(t("session.no_sessions_hint"));
        return;
      }
      if (!query) {
        // Единый интерактивный режим (вместо трёх дубликатов):
        // нумерованный список + вопрос номер/имя/id. Ctrl+K — шорткат сюда же.
        const active = ctx.sessionManager!.getActive();
        ctx.output.writeLine(pc.dim(t("session.available")));
        for (let i = 0; i < sessions.length; i++) {
          const s = sessions[i];
          const marker = s.id === active ? pc.green(" *") : "  ";
          ctx.output.writeLine(pc.dim(` ${marker} ${i + 1}. ${s.id}  ${s.name}`));
        }
        const ask = ctx.input?.question?.bind(ctx.input);
        if (!ask) {
          ctx.output.writeLine(pc.dim(`\n  ${t("repl.resume_usage")}`));
          return;
        }
        let answer = "";
        try {
          answer = (await ask(t("repl.session_pick"))).trim();
        } catch {
          return;
        }
        if (!answer) return;
        const picked = resolveSession(sessions, answer);
        const full = picked ? sessions.find((s) => s.id === picked.id) : undefined;
        if (!picked || !full) {
          ctx.output.writeLine(t("session.no_match", { query: answer }));
          return;
        }
        switchToSession(ctx, full);
        return;
      }
      const match = resolveSession(sessions, query);
      const full = match ? sessions.find((s) => s.id === match.id) : undefined;
      if (!match || !full) {
        ctx.output.writeLine(t("session.no_match", { query }));
        return;
      }
      switchToSession(ctx, full);
    },
  });

  ctx.registerCommand({
    name: "rename",
    description: t("repl.rename"),
    usage: t("repl.rename_usage"),
    action: (args: string[]) => {
      const name = args.join(" ");
      if (!name) {
        ctx.output.writeLine(t("repl.rename_usage"));
        return;
      }
      const active = ctx.sessionManager!.getActive();
      if (!active) {
        ctx.output.writeLine(t("session.no_active"));
        return;
      }
      ctx.sessionManager!.rename(active, name);
      ctx.output.writeLine(t("session.renamed", { name }));
    },
  });

  ctx.registerCommand({
    name: "delete",
    description: t("repl.delete"),
    aliases: ["rm"],
    usage: t("repl.delete_usage"),
    action: (args: string[]) => {
      const query = args[0];
      if (!query) {
        ctx.output.writeLine(t("repl.delete_usage"));
        return;
      }
      const sessions = ctx.sessionManager!.list();
      const match = sessions.find((s) => s.id === query || s.id.startsWith(query));
      if (!match) {
        ctx.output.writeLine(t("session.no_match", { query }));
        return;
      }
      ctx.sessionManager!.delete(match.id);
      // План следует за сессией: слот удалённой сессии не оставляем мусором.
      try {
        ctx.agent
          .getModule<{ forgetSession(id: string): void }>("execution")
          ?.forgetSession(match.id);
      } catch (err) {
        // best-effort: слот удалённой сессии мог остаться — сигнал обязателен.
        reportPlanFailure(ctx, "plan.forget_session", err);
      }
      ctx.output.writeLine(`${t("session.deleted", { id: match.id })}: ${match.name}`);
    },
  });

  ctx.registerCommand({
    name: "undo",
    description: t("repl.undo"),
    usage: t("repl.undo_usage"),
    action: async (args) => {
      await runUndo(args, (line, stream) => ctx.output.writeLine(line, stream));
    },
  });
}
