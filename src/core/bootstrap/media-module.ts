// Создание и регистрация опционального медиа-модуля (держит modules-phase ≤300).
import { MediaModule } from "../../modules/media/module.js";
import { mediaModuleDef } from "../../modules/media/lifecycle.js";
import type { ModuleRegistry } from "../../modules/registry";
import type { ModulesPhaseInput } from "./state";

export { mediaModuleDef };

export function createMediaModule(input: ModulesPhaseInput, registry: ModuleRegistry): MediaModule | undefined {
  if (!input.config.media?.enabled) return undefined;
  const media = new MediaModule(
    input.config.media.pollMs,
    () => input.config.media?.enabled ?? true,
    {
      capture: input.config.media.captureEnabled !== false,
      device: input.config.media.captureDevice,
      log: (message, level = "info") => {
        if (level === "warn") input.logger.warn(message);
        else input.logger.info(message);
      },
    },
  );
  registry.register(media);
  return media;
}
