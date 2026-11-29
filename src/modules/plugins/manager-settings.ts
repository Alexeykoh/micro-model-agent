// Мост реестра к стору настроек: один стор на менеджер, кэш по mtime файла.
// Плагины читают эффективные значения через `ctx.settings`, менеджер — через
// `getSettings()`; смена набора плагинов сбрасывает кэш.
import type { AgentPlugin, PluginSettingsAccess } from "../types";
import { PluginSettingsStore } from "./settings-store";

/** Реализация доступа поверх `PluginSettingsStore`. */
export class ManagerSettings implements PluginSettingsAccess {
  private readonly store: PluginSettingsStore;

  constructor(find: (name: string) => AgentPlugin | null) {
    this.store = new PluginSettingsStore(find);
  }

  /** Копия: один кэшированный объект не должен правиться плагинами на месте. */
  get(name: string): Record<string, unknown> {
    return { ...this.store.getEffective(name) };
  }

  /** Сбросить кэш (смена реестра или правка файла настроек извне). */
  invalidate(name?: string): void {
    this.store.invalidate(name);
  }
}
