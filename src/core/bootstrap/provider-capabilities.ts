/**
 * Стартовая проба возможностей с учётом холодных локальных бэкендов.
 * Вынесено из `provider-phase.ts` (правило 6: файл ≤300 строк).
 */
import {
  discoverCapabilities,
  type DiscoveredCapabilities,
} from "../agent/provider-probes";
import {
  readCachedCapabilities,
  writeCachedCapabilities,
} from "../../modules/providers/capabilities-cache";
import { markReasoningReprobe } from "../agent/reasoning-reprobe";
import type { ProviderProbesBox } from "../agent/deps";

/** Эндпоинт активной записи (тот же вид, что `activeProviderEndpoint`). */
export interface CapabilitiesEndpoint {
  baseUrl: string;
  apiKey?: string;
  type: string;
}

/**
 * Синхронная часть стартовой пробы (GC9TGK): последний успешный verdict из
 * дискового кэша. Сеть не входит в путь старта — её догоняет фоновая
 * `probeStartupCapabilities`, а живой `capabilitiesRef` обновляется по резолву.
 * Пустой кэш означает «пока неизвестно», а не «недоступно» (INV-15).
 */
export function cachedStartupCapabilities(
  endpoint: CapabilitiesEndpoint,
  model: string,
): DiscoveredCapabilities {
  const cached = readCachedCapabilities(endpoint.baseUrl, model);
  return cached ? { reachable: true, capabilities: cached } : { reachable: undefined };
}

/**
 * Старт пробы без ожидания сети (GC9TGK): синхронная часть — из кэша,
 * сетевая — в фоне, живой бокс обновляется по резолву. Отказ не валит старт,
 * но сохраняется в DeferredBoot (INV-12).
 */
export function startStartupCapabilitiesProbe(
  endpoint: CapabilitiesEndpoint,
  model: string,
  opts: { probeOffSwitch?: boolean },
  ref: ProviderProbesBox,
): Promise<DiscoveredCapabilities> {
  const cached = cachedStartupCapabilities(endpoint, model);
  if (cached.capabilities) ref.probe = cached.capabilities;
  const promise = probeStartupCapabilities(endpoint, model, opts, ref);
  void promise.then(
    (native) => {
      if (native.capabilities) ref.probe = native.capabilities;
      // Кэш — «known capabilities», а не «сейчас доступен»: свежий отказ
      // сети обязан перебить stale-вердикт (иначе publishReasoningCaps врёт).
      ref.reachable = native.reachable === true;
    },
    () => {
      // Причина отказа записана в DeferredBoot; fail-open без неё запрещён.
    },
  );
  return promise;
}

/**
 * llama-swap на холодную модель отвечает 409 на `/props?model=…&autoload=false`,
 * поэтому после неудачной native-пробы берём последний настоящий verdict для
 * той же пары из кэша (TTL 24 ч). Кэш обновляется только успешной пробой.
 */
export async function probeStartupCapabilities(
  endpoint: CapabilitiesEndpoint,
  model: string,
  opts: { probeOffSwitch?: boolean } = {},
  ref?: ProviderProbesBox,
): Promise<DiscoveredCapabilities> {
  const native = await discoverCapabilities(endpoint, model, opts);
  const result: DiscoveredCapabilities = native.capabilities
    ? native
    : {
        ...native,
        capabilities:
          native.reachable === true ? readCachedCapabilities(endpoint.baseUrl, model) : undefined,
      };
  if (native.capabilities) writeCachedCapabilities(endpoint.baseUrl, model, native.capabilities);
  markReasoningReprobe(ref, result, endpoint.type);
  return result;
}
