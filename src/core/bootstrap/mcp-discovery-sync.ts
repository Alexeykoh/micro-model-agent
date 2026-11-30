/**
 * Синхронизация вклада MCP после фоновой discovery (GC9TGK).
 *
 * И тулы, и промпт-блок собираются до резолва discovery (otherwise первый
 * ответ ждал бы сервер), поэтому оба обновляются по завершении: реестр тулов
 * через единственную точку записи (INV-2), а блок — на месте, чтобы не сдвинуть
 * его позицию в системном промпте и не порвать KV-префикс.
 */
import type { Logger } from "../../logger/app-logger";
import type { ToolRegistry } from "../../tools/registry";
import { upsertOwnedTool } from "../module-host";
import type { MCPModule } from "../../modules/mcp/module";
import type { PromptBlock } from "../types";
import type { DeferredBoot } from "./deferred-boot";

/** Плейсхолдеры `connect` → настоящие тулы; `ToolExecutor` читает реестр живым. */
function refreshMcpTools(mcp: MCPModule, toolRegistry: ToolRegistry): void {
  const desired = mcp.getToolDefinitions();
  const names = new Set(desired.map((tool) => tool.name));
  for (const tool of toolRegistry.getAll()) {
    if (tool.owner === "mcp" && !names.has(tool.name)) toolRegistry.unregister(tool.name);
  }
  for (const tool of desired) upsertOwnedTool(toolRegistry, tool, "mcp");
}

/**
 * Обновляет уже собранный статический MCP-блок. `PromptBuilder` держит ссылку
 * на объект и читает `content` на каждом ходе — мутация видна модели сразу.
 * При неуспешной discovery блок честно помечается деградировавшим (INV-6/12).
 */
export function refreshMcpPromptBlock(mcp: MCPModule, blocks: PromptBlock[]): void {
  const block = blocks.find((b) => b.source === "mcp");
  if (!block) return;
  const fresh = mcp.getSystemPromptBlock();
  if (!fresh) {
    block.content = "";
    block.estimatedTokens = 0;
    block.degraded = { reason: "MCP discovery failed — no server available" };
    return;
  }
  block.content = fresh.content;
  block.estimatedTokens = fresh.estimatedTokens;
  block.degraded = undefined;
}

/** Подписка на discovery: обновляем тулы и блок; причина отказа уже записана. */
export function subscribeMcpDiscovery(opts: {
  mcp: MCPModule;
  toolRegistry: ToolRegistry;
  promptBlocks: PromptBlock[];
  deferred?: DeferredBoot;
  logger?: Logger;
}): void {
  const discovery = opts.mcp.getDiscoveryPromise();
  if (!discovery) return;
  const refresh = (): void => {
    refreshMcpTools(opts.mcp, opts.toolRegistry);
    refreshMcpPromptBlock(opts.mcp, opts.promptBlocks);
  };
  const tracked = opts.deferred
    ? opts.deferred.run("mcpDiscovery", discovery, opts.logger)
    : discovery;
  // Причина фиксируется всегда — и при отказе discovery, и при падении самого
  // refresh (иначе новый промис отклоняется без обработчика, INV-12).
  void tracked.then(
    () => {
      try {
        refresh();
      } catch (e) {
        opts.logger?.warn(`MCP discovery sync failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
    (e: unknown) => {
      // DeferredBoot и MCPModule уже пишут причину — дублируем только без них.
      if (!opts.deferred) {
        opts.logger?.warn(`MCP discovery failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    },
  );
}
