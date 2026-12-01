/**
 * Контракт MCP-модуля для `ModuleHost` (INV-5/8).
 *
 * Модуль объявляет свою критичность сам: MCP не критичен (медленный/чужой
 * сервер не должен валить boot), а таймаут `setup` принадлежит хосту, не
 * модулю — раньше он был ad-hoc в bootstrap.
 */
import type { ModuleDef } from "../../core/module-host";
import type { MCPModule } from "./module";

/** Метаданные модуля для статических реестров (build composition, W-BC0). */
export const MCP_MODULE_META = { name: "mcp", critical: false } as const;

/** Определение MCP для `ModuleHost`: не критичен, setup = `initialize()`. */
export function mcpModuleDef(mcp: MCPModule): ModuleDef {
  return {
    ...MCP_MODULE_META,
    setup: () => mcp.initialize(),
    // GC9TGK: отменяет discovery, если хост гасится до её резолва (one-shot/ошибка).
    teardown: () => mcp.dispose(),
    health: () => mcp.health(),
    tools: () => mcp.getToolDefinitions(),
    promptBlocks: () => {
      const block = mcp.getSystemPromptBlock();
      return block ? [block] : null;
    },
    hooks: () => mcp.getPlugin(),
  };
}
