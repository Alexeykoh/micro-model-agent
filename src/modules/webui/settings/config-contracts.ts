// Контракт ответа `GET /api/config`: аддитивное поле allowlist панелей edition.
// Без манифеста поле отсутствует — дефолтный путь байт-в-байт прежний.
import type { AppConfig } from "../../../config/types";
import type { ConfigRegistryEntry } from "../../../runtime/config-view";

export interface ConfigGetResponse {
  config: AppConfig;
  registry: ConfigRegistryEntry[];
  version: number;
  webToken: string | null;
  /** Id панелей активного edition; пустой массив — fail closed (ни одной). */
  editionPanels?: string[];
}
