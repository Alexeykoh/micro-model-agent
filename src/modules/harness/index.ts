// Публичная поверхность harness-представления (H18.2): типы, нормализация,
// источники `session`/`live`. CLI из H18.3 импортирует только отсюда.
export {
  normalizeBlocks,
  normalizeConfig,
  normalizeMissing,
  normalizeSkills,
  normalizeText,
  normalizeTools,
  sha256Short,
  serializeHarnessView,
} from "./view";
export type {
  HarnessBlockView,
  HarnessConfigInput,
  HarnessConfigView,
  HarnessMemoryView,
  HarnessMissingSection,
  HarnessSkillView,
  HarnessSystemView,
  HarnessToolView,
  HarnessView,
  HarnessViewSource,
} from "./view";
export {
  harnessViewFromEntries,
  harnessViewFromLogText,
  harnessViewFromSnapshot,
  readSessionHarnessView,
} from "./view-session";
export { buildLiveHarnessView } from "./view-live";
export type {
  HarnessPromptBlockInfo,
  HarnessPromptBlockInput,
  HarnessPromptBuild,
  HarnessPromptBuilder,
  LiveHarnessDeps,
  LiveSkillInput,
  LiveToolInput,
} from "./view-live";
