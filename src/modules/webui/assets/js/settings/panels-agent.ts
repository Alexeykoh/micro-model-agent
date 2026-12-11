// Agent settings panel: verifier (critic) / experts / sub-agents / decisions /
// tools as focused tabs. Critic goes first and is the tab the panel opens on: it
// is the one switch every operator checks on entering Agent, so it must be
// visible without a click (the card itself is `agent.critic` in
// PANEL_SECTIONS.agent). The registry table stays the single source of truth.
import { el } from "../dom.js";
import { t } from "../i18n.js";
import { api } from "../api.js";
import type { Dict } from "../core/store/types.js";
import { sectionsFor } from "./panel-visibility.js";
import { renderSectionsInto } from "./panels-shared.js";

const TABS: Array<[string, string, string[]]> = [
  ["critic", "web.settings.tab_agent_critic", ["agent.critic", "agent.critic.tuning", "agent.hallucination"]],
  ["experts", "web.settings.tab_agent_experts", ["agent.experts"]],
  ["subagents", "web.settings.tab_agent_subagents", ["agent.subagent"]],
  ["decisions", "web.settings.tab_agent_decisions", ["agent.decision", "agent.decision.tuning"]],
  ["tools", "web.settings.tab_agent_tools", ["agent.tools"]],
];

let activeTab = "critic";

/**
 * Probe row for the decision layer: the generic registry renderer has no
 * buttons, and a connectivity check must live next to the endpoint it checks.
 */
function decisionProbeBlock(): HTMLElement {
  const card = el("div", "settings-section");
  const head = el("div", "sec-head");
  head.appendChild(el("span", "sec-title", t("web.settings.decision.probe.title")));
  card.appendChild(head);
  card.appendChild(el("div", "sec-desc", t("web.settings.decision.probe.desc")));

  const body = el("div", "sec-body");
  const row = el("div", "row");
  const left = el("div", "row-label");
  left.appendChild(el("span", "row-name", t("web.settings.decision.probe.label")));
  const result = el("span", "row-desc", "");
  left.appendChild(result);
  const button = el("button", "btn", t("web.settings.decision.probe.button"));
  button.type = "button";
  button.addEventListener("click", () => {
    void runDecisionProbe(button, result);
  });
  row.appendChild(left);
  row.appendChild(button);
  body.appendChild(row);
  card.appendChild(body);
  return card;
}

async function runDecisionProbe(button: HTMLButtonElement, result: HTMLElement): Promise<void> {
  button.disabled = true;
  result.textContent = t("web.settings.decision.probe.running");
  const response = await api<Dict>("/api/decision/test", { method: "POST", body: {} });
  const data = response.data || {};
  if (response.ok && data.ok) {
    result.textContent = t("web.settings.decision.probe.ok", {
      ms: Number(data.latencyMs ?? 0),
      model: String(data.model ?? ""),
    });
  } else {
    result.textContent = t("web.settings.decision.probe.fail", {
      error: String(data.error ?? (response.status || "network")),
    });
  }
  button.disabled = false;
}

export function renderAgentPanel(): void {
  const container = document.querySelector<HTMLElement>('[data-panel="agent"]');
  if (!container) return;
  container.textContent = "";
  const sections = sectionsFor("agent");

  const panes: Record<string, HTMLElement> = {};
  const buttons = new Map<string, HTMLButtonElement>();
  const select = (key: string): void => {
    if (!panes[key]) return;
    activeTab = key;
    for (const [name, node] of Object.entries(panes)) node.hidden = name !== key;
    for (const [name, btn] of buttons) {
      btn.classList.toggle("on", name === key);
      btn.setAttribute("aria-selected", name === key ? "true" : "false");
    }
  };

  const tabs = el("div", "settings-tabs");
  tabs.setAttribute("role", "tablist");
  TABS.forEach(([key, labelKey, ids]) => {
    const pane = el("div", "settings-pane");
    pane.setAttribute("role", "tabpanel");
    pane.dataset.pane = key;
    renderSectionsInto(
      pane,
      sections.filter((s: Dict) => ids.includes(String(s.id))),
    );
    if (key === "decisions") pane.appendChild(decisionProbeBlock());
    panes[key] = pane;

    const btn = el("button", "settings-tab", t(labelKey));
    btn.type = "button";
    btn.setAttribute("role", "tab");
    btn.addEventListener("click", () => select(key));
    tabs.appendChild(btn);
    buttons.set(key, btn);
  });

  container.appendChild(tabs);
  Object.values(panes).forEach((node) => container.appendChild(node));
  select(activeTab);
}
