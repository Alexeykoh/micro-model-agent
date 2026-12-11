/**
 * Определение модуля `documents` (INV-D3/D5/D7): некритичен, без настроек —
 * вкл/выкл только в коде (`handlers/index.ts`). Тулы собираются хостом
 * (`collectTools`), отдельной регистрации не требуют. Всего четыре тула —
 * жёсткий бюджет спеки для маленьких моделей: карта, чтение, индекс, поиск.
 */
import type { ModuleDef } from "../../core/module-host";
import { coreImageResize, type ImageResizePort } from "../../core/api/index";
import { buildRegistry, DOCUMENTS_ENABLED } from "./registry";
import { teardownIndexJobs } from "./jobs";
import { documentFindTool } from "./tools/document-find";
import { documentIndexTool } from "./tools/document-index";
import { documentMapTool } from "./tools/document-map";
import { documentReadTool } from "./tools/document-read";

/** Метаданные модуля для статических реестров (build composition, W-BC0). */
export const DOCUMENTS_MODULE_META = { name: "documents", critical: false } as const;

/** Определение модуля `documents` (INV-D3/D5/D7): некритичен, без настроек. */
export function documentsModuleDef(imageResize: ImageResizePort = coreImageResize): ModuleDef {
  const registry = buildRegistry();
  return {
    ...DOCUMENTS_MODULE_META,
    requires: [],
    health: () => ({
      status: "ok",
      reason: DOCUMENTS_ENABLED ? undefined : "DOCUMENTS_ENABLED=false",
    }),
    teardown: () => teardownIndexJobs(),
    tools: () =>
      DOCUMENTS_ENABLED
        ? [
            documentMapTool(registry),
            documentReadTool(registry, imageResize),
            documentIndexTool(registry),
            documentFindTool(registry),
          ]
        : [],
  };
}
