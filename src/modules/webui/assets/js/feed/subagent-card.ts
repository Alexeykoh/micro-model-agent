// Card for the `subagent` tool row in the feed.
//
// The row used to be a flat `.act` line whose long task text wrapped into an
// unreadable block. It is now a proper card: the MMART mascot on the left
// (exactly the one the top-right subagent grid renders), a kicker with the
// localized tool label, a state chip, the delegated task and a meta footer.
//
// Three visual variants are available (`console` / `soft` / `bracket`); they
// share the same DOM and theme tokens, so every theme keeps working. The
// variant lives on `data-variant` and is chosen by the caller.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { labelOf, formatMs } from "../format.js";
import { createFace, setFaceState, type FaceState } from "../loader.js";
import type { Dict } from "../core/store/types.js";
import { buf, runFaceState } from "./subagent-buffer.js";

export type SubagentCardVariant = "console" | "soft" | "bracket";

/** Variant used by the live feed. Preview passes one explicitly. */
export const SUBAGENT_CARD_VARIANT: SubagentCardVariant = "soft";

/** Handles the feed needs to keep updating after the card is built. */
export interface SubagentCard {
  root: HTMLElement;
  face: HTMLElement;
  status: HTMLElement;
  state: HTMLElement;
  meta: HTMLElement;
}

export interface SubagentCardOpts {
  task: string;
  toolCallId?: string | number;
  runId?: string;
  variant?: SubagentCardVariant;
}

function statusText(meta: Dict): string {
  const status = String(meta.status || "running");
  if (status === "done") return t("web.subagent.done");
  if (status === "failed") return t("web.subagent.failed");
  if (status === "interrupted") return t("web.subagent.interrupted");
  return t("web.subagent.running");
}

function durationText(meta: Dict): string {
  if (typeof meta.durationMs === "number" && meta.durationMs >= 0) {
    return formatMs(meta.durationMs);
  }
  if (typeof meta.startedAt === "number" && (!meta.status || meta.status === "running")) {
    return formatMs(Math.max(0, Date.now() - meta.startedAt));
  }
  return "";
}

/** Meta footer: agent · model · duration · iterations, only what is known. */
function metaText(meta: Dict): string {
  const parts: string[] = [];
  if (meta.agent) parts.push(String(meta.agent));
  if (meta.model) parts.push(String(meta.model));
  const dur = durationText(meta);
  if (dur) parts.push(dur);
  if (typeof meta.iterations === "number") {
    parts.push(t("web.subagents.iters", { n: String(meta.iterations) }));
  }
  return parts.join(" · ");
}

/** Builds the card row; callers own click/keyboard wiring. */
export function buildSubagentCard(opts: SubagentCardOpts): SubagentCard {
  const task = String(opts.task || "");
  const root = el("article", "act srun-card");
  root.dataset.variant = opts.variant || SUBAGENT_CARD_VARIANT;
  if (opts.toolCallId != null && opts.toolCallId !== "") {
    root.dataset.toolCallId = String(opts.toolCallId);
  }

  const head = el("div", "srun-card-head");
  const slot = el("span", "srun-face");
  const face = createFace(opts.runId ? runFaceState(buf(opts.runId)) : "think", "sm");
  slot.appendChild(face);
  head.appendChild(slot);

  const titles = el("div", "srun-card-titles");
  titles.appendChild(el("span", "lab srun-card-kicker", labelOf("subagent")));
  const state = el("span", "srun-card-state", t("web.subagent.running"));
  state.dataset.state = "running";
  titles.appendChild(state);
  head.appendChild(titles);

  const status = el("span", "ok");
  head.appendChild(status);
  root.appendChild(head);

  const taskEl = el("p", "args srun-card-task");
  taskEl.textContent = task;
  taskEl.title = task;
  root.appendChild(taskEl);
  root.dataset.expanded = "false";

  const foot = el("div", "srun-card-foot");
  const meta = el("span", "srun-card-meta");
  foot.appendChild(meta);
  if (task) {
    const toggle = el("button", "srun-card-toggle");
    toggle.type = "button";
    toggle.setAttribute("aria-expanded", "false");
    toggle.textContent = t("web.subagent.expand");
    toggle.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const expanded = root.dataset.expanded !== "true";
      root.dataset.expanded = expanded ? "true" : "false";
      toggle.setAttribute("aria-expanded", expanded ? "true" : "false");
      toggle.textContent = t(expanded ? "web.subagent.collapse" : "web.subagent.expand");
    });
    foot.appendChild(toggle);
  }
  root.appendChild(foot);

  return { root, face, status, state, meta };
}

/** Applies live run metadata to an already-built card (status chip + footer). */
export function applyCardMeta(root: HTMLElement | null, meta: Dict): void {
  if (!root || !root.classList.contains("srun-card")) return;
  const state = root.querySelector(".srun-card-state") as HTMLElement | null;
  if (state) {
    state.textContent = statusText(meta);
    state.dataset.state = String(meta.status || "running");
  }
  const foot = root.querySelector(".srun-card-meta") as HTMLElement | null;
  if (foot) foot.textContent = metaText(meta);
  const face = root.querySelector(".srun-face .mdl") as HTMLElement | null;
  if (face) {
    const runId = String(meta.runId || "");
    const status = String(meta.status || "running");
    const state: FaceState = runId
      ? runFaceState(buf(runId))
      : status === "done"
        ? "done"
        : status === "failed"
          ? "error"
          : status === "interrupted"
            ? "stop"
            : "think";
    setFaceState(face, state);
  }
}
