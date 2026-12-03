// Demo: draw rich blocks in the `mma web` chat through `ctx.webUi`.
//
// The plugin never touches the web bundle: the server accepts data nodes from
// the closed `mma-web-ui` set and the web renders them with native chrome.
//
// Install: copy this folder to `~/.mma/plugins/` (or `<project>/.mma/plugins/`)
// and start `mma web`. Every finished tool gets a small report block; the
// "details" action updates it in place, "hide" removes it.
"use strict";

const MAX_SHOWN = 8;

function summarize(args) {
  const rows = [];
  for (const [key, value] of Object.entries(args || {})) {
    if (rows.length >= MAX_SHOWN) break;
    rows.push({ key, value: String(value).slice(0, 160) });
  }
  return rows;
}

const plugin = {
  name: "web-ui-demo",
  version: "0.1.0",
  description: "Демо универсального mma-web-ui: блоки плагина в ленте и у карточки тула",
  minMmaVersion: "0.26.0",
  permissions: [],

  onAfterTool(ctx, call, result) {
    const webUi = ctx.webUi;
    if (!webUi || !webUi.available()) return;
    const rows = summarize(call.arguments);
    if (typeof result.output === "string") {
      rows.push({ key: "output", value: result.output.replace(/\s+/g, " ").slice(0, 200) });
    }
    const blockId = webUi.emit(
      {
        kind: "list",
        items: [
          { kind: "callout", tone: "info", title: "web-ui-demo", text: call.name + " finished" },
          { kind: "kv", rows },
          {
            kind: "actions",
            actions: [
              { id: "details", label: "details", style: "primary" },
              { id: "hide", label: "hide", style: "danger" },
            ],
          },
        ],
      },
      { anchor: { tool: call.id } },
    );
    if (blockId) this._blocks.add(blockId);
  },

  onWebAction(ctx, req) {
    const webUi = ctx.webUi;
    if (!webUi) return;
    if (req.actionId === "hide") {
      webUi.remove(req.blockId);
      this._blocks.delete(req.blockId);
      return;
    }
    if (req.actionId === "details") {
      webUi.update(req.blockId, {
        kind: "callout",
        tone: "info",
        title: "web-ui-demo",
        text: "Action reached the plugin and updated block " + req.blockId,
      });
    }
  },
};

// Loader reads `mod.default || mod.plugin` (same shape as `export default`).
module.exports = { default: plugin };

// Per-instance bookkeeping (the loader may keep one instance per process).
Object.defineProperty(plugin, "_blocks", { value: new Set(), enumerable: false });
