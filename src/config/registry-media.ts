// Ключи опционального детектора системной музыки (модуль media).
import type { ConfigKeyDef } from "./registry";
import { bool, int } from "./registry-extra-factories";
import { DEFAULTS } from "./defaults";

export const MEDIA_DEFS: ConfigKeyDef[] = [
  bool("media.enabled", "media", false,
    (c) => c.media?.enabled ?? DEFAULTS.media!.enabled,
    (c, v) => { c.media = { ...structuredClone(DEFAULTS.media!), ...c.media }; c.media.enabled = v as boolean; }),
  int("media.pollMs", "media", 250, 10000, 250, false,
    (c) => c.media?.pollMs ?? DEFAULTS.media!.pollMs,
    (c, v) => { c.media = { ...structuredClone(DEFAULTS.media!), ...c.media }; c.media.pollMs = v as number; }),
];
