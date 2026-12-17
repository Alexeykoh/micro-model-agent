/** Мост финального гейта к плагинам: причина или null. */
import type { AgentDeps } from "../agent";
import type { GatesInput } from "./loop-gates";

export async function pluginFinalVeto(
  host: AgentDeps,
  text: string,
  task?: string,
): Promise<string | null> {
  return (
    (await host.pluginManager?.runOnBeforeFinal?.(
      {
        sessionId: host.sessionManager?.getActiveMeta?.()?.id,
        contextManager: host.contextManager,
        logger: host.logger,
        baseDir: host.baseDir,
        config: host.config,
        // Запрос пользователя: плагин должен отличать «сделай» от «выполнена?»
        // и не разворачивать status-вопрос в реализацию (ses_mxnazmfq).
        ...(task ? { task } : {}),
      },
      text,
    )) ?? null
  );
}

/** Применяет veto: директива, сброс черновика; true — ход продолжается. */
export async function applyPluginFinalVeto(
  host: AgentDeps,
  inp: GatesInput,
  text: string,
): Promise<boolean> {
  const reason = await pluginFinalVeto(host, text, inp.input);
  if (!reason) return false;
  host.contextManager.addMessage({
    role: "user",
    content: `<system-summary>${reason}</system-summary>`,
  });
  inp.state.suppressRepetitionRetry = true;
  inp.auditGate.discard?.();
  inp.draft?.discard();
  return true;
}
