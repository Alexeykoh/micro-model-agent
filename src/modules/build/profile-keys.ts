/**
 * Статический каталог ключей конфига, объявленных модулями (INV-21).
 *
 * `ModuleHost.setup()` регистрирует `configKeys()` уже после фазы конфига, а
 * config profile применяется раньше — без этого каталога профиль с модульным
 * ключом (`execution.autoAdvance`) падал бы на boot как `unknown-key`.
 *
 * Каталог обязан совпадать с `configKeys()` модулей; расхождение ловит
 * `tests/build/profile-keys.test.ts`.
 */
import { registerConfigKeys } from "../../config/module-keys";
import { EXECUTION_CONFIG_KEYS } from "../execution/lifecycle";

/** Регистрирует модульные ключи до применения профиля. Идемпотентно. */
export function registerModuleConfigKeysAtBoot(): void {
  registerConfigKeys(EXECUTION_CONFIG_KEYS);
}
