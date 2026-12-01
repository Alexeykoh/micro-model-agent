// Плоские записи плагинов и детальный список. Вынесено из `manager.ts`, чтобы
// реестр оставался в пределах правила 6 (≤300 строк).
import type { AgentPlugin } from "../types";
import type { PluginInfo } from "./manager-types";
import type { PluginRecord } from "./records";
import { buildRecord } from "./records";

export class PluginRecordsView {
  private cache: PluginRecord[] | null = null;
  private version = -1;

  constructor(
    private readonly all: () => AgentPlugin[],
    private readonly loadedAtOf: (name: string) => number | undefined,
    private readonly isEnabled: (name: string) => boolean,
    private readonly versionOf: () => number,
  ) {}

  invalidate(): void {
    this.cache = null;
  }

  /** Записи для всех поверхностей; кэш инвалидируется версией гейта. */
  getRecords(): PluginRecord[] {
    const version = this.versionOf();
    if (!this.cache || this.version !== version) {
      this.cache = this.all().map((plugin) => {
        const loadedAt = this.loadedAtOf(plugin.name);
        return buildRecord(plugin, {
          enabled: this.isEnabled(plugin.name),
          ...(loadedAt !== undefined ? { loadedAt } : {}),
        });
      });
      this.version = version;
    }
    return this.cache.map((r) => ({ ...r }));
  }

  getPluginInfos(): PluginInfo[] {
    return this.all().map((plugin) => ({ plugin, source: plugin.source }));
  }
}
