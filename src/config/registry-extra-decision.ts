// Ключи домена `decision`: слой решений (Jev) выключен по умолчанию.
import type { AppConfig } from "./types";
import type { ConfigKeyDef } from "./registry";
import { DEFAULTS } from "./defaults";
import { bool, enumOf, int } from "./registry-extra-factories";

const DOMAIN = "decision";
const PROVIDERS = ["opencode", "typesafe"] as const;

/** Лениво создаёт/возвращает гнездо `decision` (дефолты — из DEFAULTS). */
function decision(c: AppConfig) {
  c.decision ??= structuredClone(DEFAULTS.decision!);
  return c.decision;
}

/** Явный endpoint — http(s)-URL; пусто = пресет провайдера. */
function validEndpointOrEmpty(value: unknown): boolean {
  const raw = String(value).trim();
  if (!raw) return true;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export const DECISION_DEFS: ConfigKeyDef[] = [
  bool("decision.enabled", DOMAIN, false,
    (c) => c.decision?.enabled ?? DEFAULTS.decision!.enabled,
    (c, v) => { decision(c).enabled = v as boolean; }),
  enumOf("decision.provider", DOMAIN, PROVIDERS, false,
    (c) => c.decision?.provider ?? DEFAULTS.decision!.provider,
    (c, v) => { decision(c).provider = v as (typeof PROVIDERS)[number]; }),
  {
    key: "decision.endpoint",
    aliases: [],
    domain: DOMAIN,
    valueType: "string",
    effects: [],
    allowEmpty: true,
    get: (c) => c.decision?.endpoint ?? DEFAULTS.decision!.endpoint,
    set: (c, v) => { decision(c).endpoint = String(v); },
    extraValidate: (_c, v) => (validEndpointOrEmpty(v) ? null : "invalid"),
  },
  {
    key: "decision.apiKey",
    aliases: [],
    domain: DOMAIN,
    valueType: "string",
    effects: [],
    allowEmpty: true,
    get: (c) => c.decision?.apiKey ?? DEFAULTS.decision!.apiKey,
    set: (c, v) => { decision(c).apiKey = String(v); },
  },
  {
    key: "decision.model",
    aliases: [],
    domain: DOMAIN,
    valueType: "string",
    effects: [],
    get: (c) => c.decision?.model ?? DEFAULTS.decision!.model,
    set: (c, v) => { decision(c).model = String(v); },
  },
  int("decision.timeoutMs", DOMAIN, 1000, 60000, 1000, false,
    (c) => c.decision?.timeoutMs ?? DEFAULTS.decision!.timeoutMs,
    (c, v) => { decision(c).timeoutMs = v as number; }),
  // `share` в парсере ограничен 5–90%, а порог confidence нужен от 0;
  // поэтому храним проценты как int.
  {
    key: "decision.minConfidence",
    aliases: [],
    domain: DOMAIN,
    valueType: "int",
    min: 0,
    max: 100,
    step: 1,
    effects: [],
    get: (c) => c.decision?.minConfidence ?? DEFAULTS.decision!.minConfidence,
    set: (c, v) => { decision(c).minConfidence = v as number; },
  },
];
