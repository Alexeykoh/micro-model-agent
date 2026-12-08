/**
 * Пробы провайдера при смене идентичности (INV-R2/R6/R8, INV-15; спека
 * `docs/specs/2026-11-10-provider-switch-probes-design.md`).
 *
 * Смена провайдера/модели (`reconfigure`, `setProvider`, `/provider use`,
 * веб-свитч) обязана перепробить ВСЕ данные бэкенда — контекст, capabilities,
 * reasoning-поддержку — иначе к новому бэкенду применялись данные прошлого
 * (а probe приоритетнее пресета, то есть хуже, чем пресет).
 *
 * Триггер — `probeIdentityOf` (model + baseUrl + active + type). `contextAuto`
 * гейтит только контекстную пробу; capabilities обновляются всегда.
 */
import type { AgentDeps, ContextProbeBox, ProviderProbesBox } from "./deps";
import type { AppConfig, ModelCapabilities, ReasoningStrategy } from "../../config/types";
import type { LLMProvider } from "../../llm/provider";
import type { ContextProbeResult } from "../../llm/provider-context";
import { activeProviderEndpoint } from "../../modules/providers/manager";
import { BUILTIN_PROVIDERS } from "../../modules/providers/presets";
import {
  readCachedCapabilities,
  writeCachedCapabilities,
} from "../../modules/providers/capabilities-cache";
import { markReasoningReprobe } from "./reasoning-reprobe";
import { errMsg } from "../../utils";

/** Идентичность модели/бэкенда, против которой гонялись пробы. */
export interface ProbeIdentity {
  model: string;
  baseUrl: string;
  active?: string;
  /** Тип записи (`lmstudio`, `openai-compat`, …) — часть идентичности (INV-W6). */
  type?: string;
}

/** Снимок идентичности активной записи (сравнение по значению, не по ссылке). */
export function probeIdentityOf(config: AppConfig): ProbeIdentity {
  const endpoint = activeProviderEndpoint(config.provider);
  return {
    model: config.model,
    baseUrl: endpoint.baseUrl,
    active: config.provider?.active,
    type: endpoint.type,
  };
}

/** Сравнение по значению (write-пути мутят живой конфиг in place). */
export function sameProbeIdentity(a: ProbeIdentity, b: ProbeIdentity): boolean {
  return (
    a.model === b.model &&
    a.baseUrl === b.baseUrl &&
    a.active === b.active &&
    a.type === b.type
  );
}

/** Узкий вид `Agent`, которым владеют пробы смены идентичности. */
export interface SwitchProbeHost {
  deps: Pick<
    AgentDeps,
    | "config"
    | "capabilitiesProbeRef"
    | "reasoningStrategy"
    | "reasoningLevels"
    | "reasoningProbe"
    | "logger"
    | "onDiagnostic"
  >;
  probePassed: boolean;
}

/** Эндпоинт активной записи для discovery-проб. */
export interface ProbeEndpointRef {
  baseUrl: string;
  apiKey?: string;
  type: string;
}

/** Итог discovery: нативные поля + capabilities с учётом выключателя. */
export interface DiscoveredCapabilities {
  model?: string;
  /** Длина загруженного инстанса (LM Studio native); иначе undefined. */
  contextLength?: number;
  capabilities?: ModelCapabilities;
  /** true — эндпоинт ответил; false — сеть/эндпоинт недоступны. */
  reachable?: boolean;
}

/**
 * Единая discovery-проба возможностей идентичности (спека
 * `2026-11-10-hosted-reasoning-off-discovery-design.md`):
 *
 * 1. native/LM Studio + llama.cpp + декларативные `/models`-capabilities;
 * 2. эмпирический выключатель reasoning: у хостед-шлюзов `reasoningOff` нигде
 *    не декларирован, а строгие серверы на неизвестный `reasoning_effort`
 *    отвечают 400 — значит «can send none» выясняется только одним минимальным
 *    запросом (кэш 24ч/1ч, повторных сетевых вызовов нет).
 *
 * `probeOffSwitch: false` — пропустить эмпирику (например, при
 * `reasoning.mode: "none"`).
 */
export async function discoverCapabilities(
  endpoint: ProbeEndpointRef,
  model: string,
  opts: { timeoutMs?: number; probeOffSwitch?: boolean } = {},
): Promise<DiscoveredCapabilities> {
  const { probeNativeCapabilities } = await import("../../llm/model-loader");
  const native = await probeNativeCapabilities(
    endpoint.baseUrl,
    model,
    opts.timeoutMs ?? 3000,
    endpoint.type,
    endpoint.apiKey,
  );
  const capabilities: ModelCapabilities = { ...(native?.capabilities ?? {}) };
  // Резолв стратегии (caps → пресет) — не «по умолчанию openai-effort»:
  // слать пробное `"none"` prompt-tag-бэкенду бесполезно.
  const presetStrategy = BUILTIN_PROVIDERS.find((p) => p.type === endpoint.type)?.capabilities
    .reasoningStrategy;
  const strategy = capabilities.reasoningStrategy ?? presetStrategy ?? "openai-effort";
  if (
    opts.probeOffSwitch !== false &&
    capabilities.reasoningOff === undefined &&
    strategy === "openai-effort"
  ) {
    const { probeReasoningOffSwitch } = await import("../../llm/reasoning-off-probe");
    const off = await probeReasoningOffSwitch(endpoint.baseUrl, model, {
      apiKey: endpoint.apiKey,
      providerType: endpoint.type,
    });
    // `null` = «не смогли спросить» — не пишем, пресет остаётся (INV-15).
    if (off !== null) capabilities.reasoningOff = off;
  }
  const hasCaps = Object.values(capabilities).some((v) => v !== undefined);
  return {
    model: native?.model,
    contextLength: native?.contextLength,
    capabilities: hasCaps ? capabilities : undefined,
    reachable: native?.reachable === true || Boolean(native?.model) || hasCaps,
  };
}

/**
 * Перезапрашивает discovery-пробу возможностей активной идентичности и
 * ПЕРЕЗАПИСЫВАЕТ `capabilitiesProbeRef.probe` — включая сброс в `undefined`,
 * если новый бэкенд не заявил capabilities (иначе чужие данные остались бы
 * и перебили пресет нового провайдера). Fail-open: сбой не блокирует свитч,
 * но диагностируется (INV-15).
 */
export async function refreshCapabilitiesProbe(
  host: SwitchProbeHost,
  config: AppConfig,
): Promise<void> {
  const ref = host.deps.capabilitiesProbeRef;
  if (!ref) return;
  // Без модели нечего пробовать: пустой id даёт каталог/максимум, а не
  // возможности выбранной модели.
  if (!config.model.trim()) {
    ref.probe = undefined;
    ref.reachable = false;
    return;
  }
  try {
    const endpoint = activeProviderEndpoint(config.provider);
    const discovered = await discoverCapabilities(endpoint, config.model, {
      probeOffSwitch: config.reasoning?.mode !== "none",
    });
    // Холодная модель не объявила reasoning, но он мог быть узнан ранее —
    // держим последнее настоящее объявление из дискового кэша (INV-R7).
    const cached = readCachedCapabilities(endpoint.baseUrl, config.model);
    const fresh = discovered.capabilities;
    const merged = fresh
      ? fresh.reasoningStrategy === undefined && cached?.reasoningStrategy !== undefined
        ? { ...cached, ...fresh }
        : fresh
      : discovered.reachable === true
        ? cached
        : undefined;
    ref.probe = merged;
    if (fresh && merged) writeCachedCapabilities(endpoint.baseUrl, config.model, merged);
    ref.reachable = discovered.reachable === true;
    markReasoningReprobe(
      ref,
      { ...discovered, capabilities: ref.probe },
      endpoint.type,
    );
  } catch (err) {
    ref.probe = undefined;
    ref.reachable = false;
    host.deps.onDiagnostic?.({
      source: "module:providers",
      operation: "provider.capabilities_probe",
      kind: "degraded",
      cause: errMsg(err),
      recoverable: true,
      detail: { model: config.model },
    });
    host.deps.logger.diagnostic(
      "warn",
      `Capabilities probe failed for "${config.model}" — falling back to provider preset: ${errMsg(err)}`,
    );
  }
}

/**
 * Публикует reasoning-резолв для новой идентичности (B2). Декларация —
 * авторитет (INV-R10), сети нет: `probePassed` теперь означает только
 * «стратегия != none» и не гейтит уровень. `deps.reasoningProbe` заменяется
 * геттером нового промиса: сессии после свитча ждут его в `session-start`.
 */
export function restartReasoningProbe(
  host: SwitchProbeHost,
  config: AppConfig,
  _provider: LLMProvider,
): void {
  const { deps } = host;
  const strategy: ReasoningStrategy | undefined = deps.reasoningStrategy;
  const passed =
    !!config.reasoning &&
    config.reasoning.mode !== "none" &&
    strategy !== undefined &&
    strategy !== "none";
  host.probePassed = passed;
  publishReasoningProbe(deps, () => Promise.resolve(passed));
}

/**
 * Публикует ленивую reasoning-пробу в ОБЩИЙ бокс (раннеры/субагенты читают
 * его же) и в deps агента-владельца. Один источник — иначе новый раннер,
 * спавненный после свитча, унаследует вердикт прошлого бэкенда.
 */
function publishReasoningProbe(
  deps: SwitchProbeHost["deps"],
  get: () => Promise<boolean>,
): void {
  const box: ProviderProbesBox | undefined = deps.capabilitiesProbeRef;
  if (box) box.reasoningProbe = get;
  deps.reasoningProbe = get;
}

/**
 * Путь `probe: false` (раннеры пула): сеть не трогаем, но чужой вердикт
 * пробы применять нельзя — сбрасываем до следующего резолва.
 */
export function invalidateReasoningProbe(host: SwitchProbeHost): void {
  // Декларация не зависит от вердикта прошлой пары: supported = стратегия.
  const strategy = host.deps.reasoningStrategy;
  host.probePassed = strategy !== undefined && strategy !== "none";
  publishReasoningProbe(host.deps, () => Promise.resolve(host.probePassed));
}

/** Публикует живой результат context-probe в общий бокс для web/раннеров. */
export function publishContextProbe(
  box: ContextProbeBox | undefined,
  value: ContextProbeResult | null,
): void {
  if (box) box.current = value;
}
