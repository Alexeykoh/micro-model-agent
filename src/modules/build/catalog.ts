/**
 * Каталог ссылок build composition из настоящих реестров (W-BC0).
 *
 * Модули — метаданные реальных `ModuleDef` (имя/критичность объявлены рядом с
 * контрактом); тулы — фактический `registerAllTools` (ядро); плагины — реальные
 * builtin-инстансы. Список поверхностей и базового набора — контракт сборки.
 * Внешние плагины и модульные тулы разрешит BC2; сейчас неизвестное имя —
 * fail closed (INV-BC-9), а не «пропустить».
 */
import { registerAllTools, ToolRegistry } from "../../tools";
import { readMmaVersion } from "../../core/version";
import { plugin as angular11Plugin } from "../plugins/builtin/angular11";
import { plugin as lintOnWritePlugin } from "../plugins/builtin/lint-on-write";
import { plugin as notifyPlugin } from "../plugins/builtin/notify";
import { plugin as telegramNotifyPlugin } from "../plugins/builtin/telegram-notify";
import { EXECUTION_MODULE_META } from "../execution/lifecycle";
import { SESSION_MODULE_META } from "../session/lifecycle";
import { INDEXER_MODULE_META } from "../indexer/lifecycle";
import { MCP_MODULE_META } from "../mcp/lifecycle";
import { MEMORY_MODULE_META } from "../memory/lifecycle";
import { BROWSER_MODULE_META } from "../browser/lifecycle";
import { LSP_MODULE_META } from "../lsp/lifecycle";
import { SKILLS_MODULE_META } from "../skills/lifecycle";
import { DOCUMENTS_MODULE_META } from "../documents/module";
import type { BuildCatalog, BuildModuleEntry, BuildToolEntry } from "./types";

/** Базовый набор ядра: манифест выбирает надстройки, а не само ядро (INV-BC-1). */
export const BUILD_BASES = ["core-v1"] as const;

/**
 * Модули фиксированного base: их нельзя исключить манифестом (INV-BC-1).
 * `critical` в `ModuleDef` описывает отказ `setup()`, а здесь — неотчуждаемость
 * ядра; поэтому список объявлен рядом с базой, а не размазан по модулям.
 */
export const BUILD_CORE_MODULES = ["execution", "session"] as const;

/** Поверхности продукта, которые можно перечислить в `surfaces`. */
export const BUILD_SURFACES = ["repl", "web", "daemon", "one-shot"] as const;

const MODULE_METAS = [
  EXECUTION_MODULE_META,
  SESSION_MODULE_META,
  INDEXER_MODULE_META,
  MCP_MODULE_META,
  MEMORY_MODULE_META,
  BROWSER_MODULE_META,
  LSP_MODULE_META,
  SKILLS_MODULE_META,
  DOCUMENTS_MODULE_META,
] as const;

/** Записи модулей из их собственных метаданных (не второй список имён). */
export function buildModuleCatalog(): BuildModuleEntry[] {
  return MODULE_METAS.map((meta) => ({
    name: meta.name,
    critical: meta.critical || (BUILD_CORE_MODULES as readonly string[]).includes(meta.name),
  }));
}

/** Тулы ядра с реальными тегами: один инстанс реестра, без bootstrap. */
export function buildToolCatalog(): BuildToolEntry[] {
  const registry = new ToolRegistry();
  registerAllTools(registry);
  return registry
    .getAll()
    .map((tool) => ({ name: tool.name, tags: tool.tags ?? [] }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** Имена builtin-плагинов из их инстансов. */
export function buildPluginCatalog(): string[] {
  return [angular11Plugin, lintOnWritePlugin, notifyPlugin, telegramNotifyPlugin]
    .map((plugin) => plugin.name)
    .sort();
}

/** Каталог для боевого CLI: версия ядра читается из package.json в рантайме. */
export function defaultBuildCatalog(): BuildCatalog {
  return {
    modules: buildModuleCatalog(),
    tools: buildToolCatalog(),
    plugins: buildPluginCatalog(),
    surfaces: [...BUILD_SURFACES],
    bases: [...BUILD_BASES],
    mmaVersion: readMmaVersion(),
  };
}
