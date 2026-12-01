/**
 * Контракт memory-модуля для `ModuleHost` (INV-2/5).
 *
 * Не критичен: без долговременной памяти агент работает, просто не помнит
 * прошлые сессии. Тулы `remember`/`recall` отдаются через единый путь сбора хоста.
 */
import type { ModuleDef } from "../../core/module-host";
import type { MemoryModule } from "./module";

/** Метаданные модуля для статических реестров (build composition, W-BC0). */
export const MEMORY_MODULE_META = { name: "memory", critical: false } as const;

/** Определение памяти: не критичен, тулы `remember`/`recall`. */
export function memoryModuleDef(memory: MemoryModule): ModuleDef {
  return {
    ...MEMORY_MODULE_META,
    health: () => memory.health(),
    tools: () => memory.getToolDefinitions(),
    // `promptBlocks` есть (преференсы/память), а `hooks` — НЕТ намеренно: у
    // `MemoryModule.getPlugin().onBuildPrompt` тот же контент, что у блока, и
    // регистрация обоих задвоила бы память в промпте (как было до миграции).
    promptBlocks: () => {
      const block = memory.getSystemPromptBlock();
      return block ? [block] : null;
    },
  };
}
