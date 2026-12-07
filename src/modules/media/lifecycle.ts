import type { ModuleDef } from "../../core/module-host.js";
import type { MediaModule } from "./module.js";

export const MEDIA_MODULE_META = { name: "media", critical: false } as const;

export function mediaModuleDef(media: MediaModule): ModuleDef {
  return {
    ...MEDIA_MODULE_META,
    setup: () => media.setup(),
    teardown: () => media.teardown(),
    health: () => media.health(),
  };
}
