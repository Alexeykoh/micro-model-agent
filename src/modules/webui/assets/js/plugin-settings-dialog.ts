// Shared entry point for the one-plugin settings subdialog. Top-level leaf so
// both `settings/*` (gear in Plugins · MCP) and `sidebar/*` (Plugins tab popup)
// open the very same dialog without importing each other's layer.
import { api } from "./api.js";
import { t } from "./i18n.js";
import { setIndicator } from "./dialog.js";
import { openSubDialog } from "./subdialog.js";
import type { Dict } from "./core/store/types.js";
import { pluginSettingsForm } from "./settings/plugin-settings-form.js";

/** Open the plugin settings subpage (manifest + its own settings file). */
export function openPluginSettings(name: string, onClose?: () => void): void {
  void api<Dict>("/api/plugins/" + encodeURIComponent(name) + "/settings").then((res) => {
    if (!res.ok || !res.data || res.data.ok !== true) {
      setIndicator(t("web.settings.plugin_settings_failed"), true);
      return;
    }
    openSubDialog(
      t("web.settings.plugin_settings_title", { name }),
      pluginSettingsForm(name, res.data),
      onClose ?? null,
    );
  });
}
