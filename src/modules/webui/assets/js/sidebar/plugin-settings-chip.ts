// Settings row for the Plugins tab details popup. Split out of `plugins.ts`
// so the interactive part stays under the 300-line rule.
import { el } from "../dom.js";
import { t } from "../i18n.js";

/** Строка «настройки плагина»: подпись + готовый чип. */
export function pluginSettingsRow(chip: HTMLElement): HTMLElement {
  const row = el("div", "kv lsp-toggle");
  row.appendChild(el("span", "dim", t("web.settings.plugin_settings_open")));
  row.appendChild(chip);
  return row;
}
