/** On-demand тул: включает скрытые категории тулов на сессию. */
import { t } from "../i18n/index";
import type { ToolDefinition } from "./types";

/**
 * On-demand активация тулов. Главный цикл показывает только
 * `config.tools.defaultTags` (+ структурные `alwaysOn`); спецтулы (web,
 * browser, memory, process) скрыты из схемы ради экономии токенов. Модель
 * включает их этим тулом; хендлер дописывает теги в общий мутабельный
 * `ctx.activeToolTags`, который цикл перечитывает каждую итерацию.
 */
export const enableToolsTool: ToolDefinition = {
  name: "enable_tools",
  security: { caps: [] },
  icon: "🔌",
  description:
    "Enable hidden tool categories for the current session. Only the essential tools are active by default. Call this with the tags you need and they become available from the next iteration. Available tags: file, code, file-advanced, shell, web, research, browser, vision, image, memory, document, agents, mcp, core, meta, plugin:<name>. Returns the newly available tools. To run a task in a separate context instead, use subagent with tool_tags.",
  alwaysOn: true,
  parameters: {
    type: "object",
    properties: {
      tags: {
        type: "array",
        items: { type: "string" },
        description:
          'Tool tags to enable (e.g. ["research"] for web_search/web_fetch, ["browser"] for the browser, ["shell"] for process management).',
      },
    },
    required: ["tags"],
  },
  handler: async (ctx, args) => {
    const requested = Array.isArray(args.tags) ? args.tags.map(String).filter(Boolean) : [];
    if (requested.length === 0) {
      return { success: false, output: t("tools.enable_no_tags") };
    }

    const rawActive = ctx.activeToolTags;
    // L4: широкий набор (пустой массив — все тулы уже в схеме) сужать некуда:
    // enable_tools на нём был бы самосаботажем (добавление тега означает
    // «только эти»). Отвечаем честно, ничего не меняя. `undefined` — НЕ wide,
    // а неизвестный набор старых поверхностей: идёт старым путём.
    if (rawActive && rawActive.length === 0) {
      return {
        success: true,
        output: t("tools.enable_all_visible"),
      };
    }
    // Неизвестный тег давал success:true без изменения схемы — модель получала
    // ложное подтверждение и галлюцинировала вызов. Проверяем по реестру, когда
    // он доступен (старые поверхности с мок-исполнителем сохраняют поведение).
    const registry = ctx.toolExecutor?.getRegistry?.();
    if (registry) {
      const known = new Set<string>();
      for (const def of registry.getAll()) {
        for (const tag of def.tags ?? []) known.add(tag);
      }
      for (const tag of requested) {
        if (!known.has(tag)) {
          return {
            success: false,
            output: t("tools.enable_unknown_tag", {
              tag,
              known: [...known].sort().join(", "),
            }),
          };
        }
      }
    }

    const active = rawActive ?? [];
    const added: string[] = [];
    for (const tag of requested) {
      if (!active.includes(tag)) {
        active.push(tag);
        added.push(tag);
      }
    }

    if (!ctx.toolExecutor) {
      return { success: false, output: t("tools.enable_no_executor") };
    }
    const nowVisible = ctx.toolExecutor.getToolDefinitions([...active]).map((t) => t.name);

    if (added.length === 0) {
      return {
        success: true,
        output: t("tools.enable_already_active", {
          tags: requested.join(", "),
        }),
      };
    }

    return {
      success: true,
      output: t("tools.enable_added", {
        tags: added.join(", "),
        tools: nowVisible.join(", "),
      }),
    };
  },
};
