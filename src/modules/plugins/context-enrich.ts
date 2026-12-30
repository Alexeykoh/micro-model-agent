// Единая точка обогащения ctx для плагинов: settings, hostBridge, webUi,
// scheduler. Копирование идёт по дескрипторам, чтобы не терять живые геттеры
// `ToolContext` (config, sessionId, sessionManager, capabilities, …).
import type {
  HostBridge,
  PluginScheduler,
  PluginSettingsAccess,
  WebUiBridgeBinder,
} from "../types";
import type { SchedulerProvider } from "./dispatch-scheduler";

export interface EnrichPluginContextOptions {
  plugin?: string;
  hostBridge?: HostBridge | null;
  webUiBinder?: WebUiBridgeBinder | null;
  settings?: PluginSettingsAccess;
  schedulerProvider?: SchedulerProvider;
}

function sessionIdOf(raw: Record<string, unknown>): string | undefined {
  const sm = raw.sessionManager as
    | { id?: unknown; getActive?: () => string | null }
    | undefined;
  if (typeof sm?.id === "string") return sm.id;
  if (typeof sm?.getActive === "function") return sm.getActive() ?? undefined;
  const direct = raw.sessionId;
  return typeof direct === "string" && direct.length > 0 ? direct : undefined;
}

function addOwn(out: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(out, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  });
}

/**
 * Вернуть ctx с подмешанными плагинными полями (значение вызывающего
 * побеждает). Дескрипторы исходного объекта сохраняются: не-enumerable
 * геттеры `ToolContext` остаются живыми.
 */
export function enrichPluginContext<T extends object>(
  ctx: T,
  opts: EnrichPluginContextOptions,
): T {
  if (!ctx || typeof ctx !== "object") return ctx;
  const raw = ctx as Record<string, unknown>;
  const hostBridge = opts.hostBridge && raw.hostBridge === undefined ? opts.hostBridge : undefined;
  const binder = opts.webUiBinder;
  const sessionId = binder && opts.plugin && raw.webUi === undefined ? sessionIdOf(raw) : undefined;
  const webUi = binder && sessionId && opts.plugin ? binder.bind(opts.plugin, sessionId) : undefined;
  const settings = opts.settings && raw.settings === undefined ? opts.settings : undefined;
  const scheduler =
    opts.plugin && opts.schedulerProvider && raw.scheduler === undefined
      ? opts.schedulerProvider(opts.plugin)
      : undefined;
  if (!hostBridge && !webUi && !settings && !scheduler) return ctx;

  const out = Object.create(
    Object.getPrototypeOf(ctx),
    Object.getOwnPropertyDescriptors(ctx),
  ) as Record<string, unknown>;
  if (hostBridge) addOwn(out, "hostBridge", hostBridge);
  if (webUi) addOwn(out, "webUi", webUi);
  if (settings) addOwn(out, "settings", settings);
  if (scheduler) addOwn(out, "scheduler", scheduler as PluginScheduler);
  return out as T;
}
