// Веб-вызов /init: гейты + один ограниченный агентский ход через INV-S2.
import { join } from "path";
import { t } from "../../../i18n/index";
import type { PreflightResult } from "../../providers/preflight";
import { preflightFromConfig } from "../../providers/preflight";
import { isSessionBusy } from "../session/session-status";
import { submitTurnFromHost, type SubmitOutcome, type WebTurnOptions } from "../session/turns";
import type {
  ConfigStore,
  HttpTransport,
  RuntimeState,
  SessionStore,
  SseTransport,
  WorkspaceStore,
} from "../state";
import { activeMeta, type Handler } from "./commands-shared";

type InitState = SessionStore &
  ConfigStore &
  WorkspaceStore &
  RuntimeState &
  SseTransport &
  HttpTransport;

export interface InitHandlerDeps {
  /** Шов для тестов: реальный вызов идёт в submitTurnFromHost. */
  submit?: (text: string, opts: WebTurnOptions) => Promise<SubmitOutcome>;
  preflight?: () => Promise<PreflightResult>;
}

export function makeInitHandler(state: InitState, deps: InitHandlerDeps = {}): Handler {
  const submit = deps.submit ?? ((text, opts) => submitTurnFromHost(state, text, opts));
  const preflight =
    deps.preflight ?? (() => preflightFromConfig({ config: state.config! }));

  return async (_args, out) => {
    const meta = activeMeta(state);
    if (!meta) {
      out(t("web.init.no_session"));
      return;
    }
    if (!state.workspace) {
      out(t("web.init.no_workspace"));
      return;
    }
    if (isSessionBusy(state, meta.id)) {
      out(t("web.init.busy"));
      return;
    }
    if (!state.config) {
      out(t("web.config.unavailable"));
      return;
    }
    const pre = await preflight();
    if (!pre.ok) {
      out(t("web.init.unavailable", { reason: pre.reason }));
      return;
    }
    const outcome = await submit(
      t("repl.init_start_prompt", { dir: join(state.workspace, "AGENTS.md") }),
      { sessionId: meta.id, init: true },
    );
    if (!outcome.ok) {
      out(t("web.init.failed", { reason: outcome.error }));
      return;
    }
    out(t("web.init.started"));
  };
}
