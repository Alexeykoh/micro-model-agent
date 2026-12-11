// Ключи опционального детектора системного звука (модуль media).
import type { ConfigKeyDef } from "./registry";
import { bool, int, str } from "./registry-extra-factories";
import { DEFAULTS } from "./defaults";

export const MEDIA_DEFS: ConfigKeyDef[] = [
  bool("media.enabled", "media", false,
    (c) => c.media?.enabled ?? DEFAULTS.media!.enabled,
    (c, v) => { c.media = { ...structuredClone(DEFAULTS.media!), ...c.media }; c.media.enabled = v as boolean; }),
  int("media.pollMs", "media", 250, 10000, 250, false,
    (c) => c.media?.pollMs ?? DEFAULTS.media!.pollMs,
    (c, v) => { c.media = { ...structuredClone(DEFAULTS.media!), ...c.media }; c.media.pollMs = v as number; }),
  bool("media.capture.enabled", "media", false,
    (c) => c.media?.captureEnabled ?? DEFAULTS.media!.captureEnabled,
    (c, v) => { c.media = { ...structuredClone(DEFAULTS.media!), ...c.media }; c.media.captureEnabled = v as boolean; }),
  str("media.capture.device", "media",
    (c) => c.media?.captureDevice ?? DEFAULTS.media!.captureDevice,
    (c, v) => { c.media = { ...structuredClone(DEFAULTS.media!), ...c.media }; c.media.captureDevice = String(v ?? ""); }),
];
