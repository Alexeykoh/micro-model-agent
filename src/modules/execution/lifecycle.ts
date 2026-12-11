/**
 * Контракт execution-модуля для `ModuleHost` (INV-2/5).
 *
 * Не критичен: без активного плана агент продолжает работать (plan/todo — надстройка
 * качества, не условие запуска). Тулы отдаёт через единый путь сбора хоста
 * (`ModuleHost.collectTools`), а не через `ModuleRegistry`.
 */
import type { ModuleDef } from "../../core/module-host";
import type { ConfigKeyDef } from "../../config/registry";
import { REBUILD } from "../../config/effects";
import { DEFAULTS } from "../../config/defaults";
import type { ExecutionModule } from "./module";

/**
 * Ключ `execution.autoAdvance` — модуль-владелец объявляет его сам (INV-21),
 * а не ручная таблица `registry-extra`. Эффекты `REBUILD` — как было в
 * `registry-extra` (сохранение поведения: ранее `reconfigure: true`).
 */
export const autoAdvanceKey: ConfigKeyDef = {
  key: "execution.autoAdvance",
  aliases: [],
  domain: "agent",
  valueType: "bool",
  effects: REBUILD,
  get: (c) => c.execution?.autoAdvance ?? DEFAULTS.execution?.autoAdvance ?? true,
  set: (c, v) => {
    c.execution ??= structuredClone(DEFAULTS.execution ?? { autoAdvance: true });
    c.execution.autoAdvance = v as boolean;
  },
};

/** Статический каталог ключей execution (регистрируется до config profile, INV-21). */
export const EXECUTION_CONFIG_KEYS: readonly ConfigKeyDef[] = [autoAdvanceKey];

/**
 * Метаданные модуля для статических реестров (build composition, W-BC0).
 * Держим их рядом с `ModuleDef`, чтобы имя/критичность не расходились.
 */
export const EXECUTION_MODULE_META = { name: "execution", critical: false } as const;

/** Определение execution-модуля: не критичен, тулы — plan/plan_step/todo/verify. */
export function executionModuleDef(exec: ExecutionModule): ModuleDef {
  return {
    ...EXECUTION_MODULE_META,
    tools: () => exec.getToolDefinitions(),
    hooks: () => exec.getPlugin(),
    configKeys: () => [...EXECUTION_CONFIG_KEYS],
  };
}
