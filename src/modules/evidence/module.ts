/**
 * Контракт evidence-модуля для `ModuleHost` (INV-2/5/7).
 *
 * Не критичен: без индекса гейты продолжают работать по старому пути до волны 2.
 * `teardown` очищает store — хендлы не переживают выключение модуля.
 */
import type { ModuleDef } from "../../core/module-host";
import { evidenceStore } from "./api";
import type { EvidenceStore } from "./store";

/** Метаданные для build composition (W-BC0). */
export const EVIDENCE_MODULE_META = { name: "evidence", critical: false } as const;

/** Определение модуля: не критичен, без тулов и промпт-блоков в волне 1. */
export function evidenceModuleDef(store: EvidenceStore = evidenceStore): ModuleDef {
  return {
    ...EVIDENCE_MODULE_META,
    requires: [],
    health: () => ({ status: "ok" }),
    teardown: () => store.clear(),
  };
}
