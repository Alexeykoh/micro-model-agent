/**
 * Контракт LSP-модуля для `ModuleHost` (INV-5/7).
 *
 * LSP не критичен (без языкового сервера агент работает, проверки деградируют)
 * и держит живые процессы серверов, поэтому обязан объявить `teardown` —
 * закрытие пула теперь часть контракта, а не деталь одного плагин-хука.
 */
import type { ModuleDef } from "../../core/module-host";
import type { LspModule } from "./module";

/** Метаданные модуля для статических реестров (build composition, W-BC0). */
export const LSP_MODULE_META = { name: "lsp", critical: false } as const;

/** Определение LSP для `ModuleHost`: не критичен, teardown = закрыть серверы. */
export function lspModuleDef(lsp: LspModule): ModuleDef {
  return {
    ...LSP_MODULE_META,
    teardown: () => lsp.close(),
    health: () => lsp.health(),
    tools: () => lsp.getToolDefinitions(),
    hooks: () => lsp.getPlugin(),
  };
}
