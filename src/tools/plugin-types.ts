// Контракт плагинов тулов: хуки до/после выполнения. Вынесено из `types.ts`
// (правило ≤300); реэкспортируется оттуда для совместимости.
import type { PluginHookContext } from "../modules/types";
import type { ToolCall, ToolResult } from "./types";

/** Хук плагина: перехват до/после выполнения тула. */
export interface PluginHook {
  name?: string;
  priority?: number;
  isBuiltin?: boolean;
  /**
   * Вернуть `false` — блокировать тул, строку — блокировать с причиной
   * (видит модель), `true` — разрешить.
   */
  onBeforeTool?(ctx: PluginHookContext, call: ToolCall): boolean | string | Promise<boolean | string>;
  onAfterTool?(ctx: PluginHookContext, call: ToolCall, result: ToolResult): void | Promise<void>;
}

/** Менеджер плагинов: доступ к зарегистрированным хукам. */
export interface PluginManager {
  getAllPlugins(): PluginHook[];
  /** Обогатить ctx плагина (settings/webUi/hostBridge/scheduler); опционально для тестовых заглушек. */
  enrichPluginContext?(ctx: object, pluginName: string): Record<string, unknown>;
}
