// Публичная поверхность harness-представления (H18.2): контракт §3 спеки,
// нормализация и источники `session`/`live`. CLI из H18.3 импортирует только отсюда.
export { HARNESS_SCHEMA } from "./types";
export type {
  Coverage,
  HarnessBlock,
  HarnessConfig,
  HarnessCoverage,
  HarnessMemory,
  HarnessParams,
  HarnessSkills,
  HarnessSource,
  HarnessSourceKind,
  HarnessSystem,
  HarnessTool,
  HarnessView,
  HarnessWarning,
} from "./types";
export {
  normalizeBlocks,
  normalizeConfig,
  normalizeMemory,
  normalizeSkills,
  normalizeText,
  normalizeTools,
  normalizeWarnings,
  serializeHarnessView,
  sha256Short,
} from "./view";
export type { HarnessConfigInput } from "./view";
export { buildHarnessViewFromSession } from "./view-session";
export type { HarnessSessionMeta } from "./view-session";
export { buildHarnessViewLive } from "./view-live";
export type {
  LiveHarnessDeps,
  LiveMemoryInput,
  LiveSkillInput,
  LiveSystemInfo,
  LiveToolInput,
} from "./view-live";
export { diffHarnessViews, HARNESS_DIFF_SCHEMA } from "./diff";
export { HARNESS_VALIDATE_SCHEMA, validateHarness } from "./validate";
export type {
  HarnessCheck,
  HarnessCheckSeverity,
  HarnessCheckStatus,
  HarnessIssue,
  HarnessProblem,
  HarnessTextParams,
  HarnessValidateDeps,
  HarnessValidateInput,
  HarnessValidateReport,
  ValidateAgentsMdInput,
  ValidateConfigKeyInput,
  ValidateMemoryInput,
  ValidateSkillInput,
  ValidateSystemInput,
  ValidateToolInput,
} from "./validate";
export type {
  HarnessChangeKind,
  HarnessDiff,
  HarnessDiffChange,
  HarnessDiffEndpoint,
  HarnessDiffUnknown,
} from "./diff";
