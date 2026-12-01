/**
 * Контракт session-модуля для `ModuleHost` (INV-5).
 *
 * Не критичен: без сессионного блока агент работает. Своих тулов не имеет, а
 * системный блок сессии собирается динамически (INV-16, `assembleDynamicPromptBlocks`),
 * поэтому `promptBlocks` не объявлен — иначе блок задвоился бы в статике.
 */
import type { ModuleDef } from "../../core/module-host";
import type { SessionModule } from "./module";

/** Метаданные модуля для статических реестров (build composition, W-BC0). */
export const SESSION_MODULE_META = { name: "session", critical: false } as const;

/** Определение session-модуля: не критичен, без тулов; хук — плагин сессии. */
export function sessionModuleDef(session: SessionModule): ModuleDef {
  return {
    ...SESSION_MODULE_META,
    hooks: () => session.getPlugin(),
  };
}
