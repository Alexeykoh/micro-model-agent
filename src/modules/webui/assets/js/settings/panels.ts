// Settings panels facade: generic registry rendering (PANEL_SECTIONS cards),
// the general "about/update" card and the ui/security bespoke panels. The
// memory / skills / plugins·MCP·LSP panels and the shared builders live in
// `panels-*.ts` (rule 6) and are re-exported here so `settings.js` and the
// settings shell keep one import site.
import { el } from "../dom.js";
import { api } from "../api.js";
import { t } from "../i18n.js";
import type { Dict } from "../core/store/types.js";
import { session } from "../store.js";
import { setIndicator } from "../dialog.js";
import { getUpdateInfo } from "../update-state.js";
import { isPanelVisible, sectionsFor } from "./panel-visibility.js";
import { buildThemeCard } from "./theme-panel.js";
import { defFor, row, renderSections } from "./panels-shared.js";

export function renderPanel(panel: string): void {
  const container = document.querySelector('[data-panel="' + panel + '"]');
  if (!container) return;
  container.textContent = "";
  // Скрытая edition-панель не должна получать даже кастомную карточку.
  if (!isPanelVisible(panel)) return;
  if (panel === "general") container.appendChild(aboutCard());
  renderSections(panel, sectionsFor(panel));
}

// General panel "about" row: installed version + update dot + install button.
// Bespoke (not a registry key) because it mixes a read-only value with an action.
function aboutCard(): HTMLElement {
  const upd = getUpdateInfo();
  const card = el("div", "settings-section master-card");
  const head = el("div", "sec-head");
  head.appendChild(el("span", "sec-title", t("web.update.sec")));
  card.appendChild(head);
  const body = el("div", "sec-body");
  const r = el("div", "row upd-row");
  const left = el("div", "row-label");
  left.appendChild(el("span", "row-name", "micro-models-agent"));
  const ver = defFor("version")?.value;
  if (ver !== undefined && ver !== null) {
    const v = el("span", "val", String(ver));
    v.title = String(ver);
    left.appendChild(v);
  }
  // Та же метка dev-сборки, что и в футере: один источник (host state).
  if (session.host?.dev === true) {
    const id = session.host.devBuildId;
    const dev = el(
      "span",
      "val dev-badge",
      typeof id === "string" && id ? t("web.env.dev_label", { id }) : t("web.env.dev"),
    );
    dev.title = t("web.env.dev_title");
    left.appendChild(dev);
  }
  r.appendChild(left);
  if (upd) {
    const right = el("div", "upd-right");
    right.appendChild(el("span", "upd-dot"));
    const btn = el("button", "upd-btn", t("web.update.install"));
    btn.type = "button";
    btn.addEventListener("click", () => void runUpdateFromSettings(btn));
    right.appendChild(btn);
    r.appendChild(right);
  }
  body.appendChild(r);
  card.appendChild(body);
  return card;
}

async function runUpdateFromSettings(btn: HTMLElement): Promise<void> {
  btn.setAttribute("disabled", "disabled");
  btn.textContent = t("web.update.installing");
  const r = await api<{ ok?: boolean; installed?: string; error?: string }>("/api/update", {
    method: "POST",
    body: {},
  });
  if (r.ok && r.data && r.data.ok) {
    setIndicator(t("web.update.installed", { latest: r.data.installed || "" }), false);
  } else {
    setIndicator(t("web.update.failed"), true);
    btn.removeAttribute("disabled");
    btn.textContent = t("web.update.install");
  }
}

// --- UI panel (mode + theme) ----------------------------------------------
// Тема — серверная настройка (`ui.themeMode`/`ui.theme`), карточка и запись
// живут в `theme-panel.ts`; здесь только разметка панели.
export function renderUiPanel(): void {
  const container = document.querySelector<HTMLElement>('[data-panel="ui"]');
  if (!container) return;
  container.textContent = "";
  if (!isPanelVisible("ui")) return;
  container.appendChild(buildThemeCard(renderUiPanel, row));
  renderSections("ui", sectionsFor("ui"));
}

export { renderSecurityPanel } from "./panels-security.js";
export {
  configLabel,
  enumLabel,
  defFor,
  descFor,
  row,
  renderSections,
  renderSectionsInto,
  settingsSection,
  chip,
  placeholderFor,
  groupHeader,
} from "./panels-shared.js";
export { renderMemoryPanel, loadMemory } from "./panels-memory.js";
export { renderSkillsPanel, loadSkills } from "./panels-skills.js";
export { renderPluginsPanel, loadPlugins, loadLsp } from "./panels-plugins.js";
