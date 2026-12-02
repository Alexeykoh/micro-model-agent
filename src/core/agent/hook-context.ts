import type { AgentDeps } from "./deps";
import type { PluginHookContext } from "../../modules/types";

/** Минимум зависимостей агента, нужный любому хуку плагина. */
type HookBaseDeps = Pick<
  AgentDeps,
  "baseDir" | "logger" | "contextManager" | "sessionManager"
>;

/**
 * Базовый контекст хуков плагинов.
 *
 * `baseDir` — рабочая директория сессии (CLI `-d`, workspace веба), а не
 * `process.cwd()`: плагин читает из неё проектные `.env`/настройки, и запуск
 * `mma web -d <проект>` из другого каталога не должен подменять ему проект.
 * До появления этого поля хуки получали контекст без `baseDir` и падали в cwd.
 */
export function hookContext(deps: HookBaseDeps): PluginHookContext {
  return {
    logger: deps.logger,
    sessionManager: deps.sessionManager?.getActiveMeta(),
    contextManager: deps.contextManager,
    baseDir: deps.baseDir,
  };
}
