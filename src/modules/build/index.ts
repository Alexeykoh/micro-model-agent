/**
 * Публичный API модуля build composition (W-BC0): контракт манифеста,
 * read-only валидация и describe. Применение/откат — BC1/BC3, здесь их нет.
 */
export {
  BUILD_BASES,
  BUILD_CORE_MODULES,
  BUILD_SURFACES,
  buildModuleCatalog,
  buildPluginCatalog,
  buildToolCatalog,
  defaultBuildCatalog,
} from "./catalog";
export { describeBuildManifest, describeEditionArtifact, emptyBuildDescribe } from "./describe";
export {
  buildAppliedEntry,
  buildEventLayers,
  buildRolledBackEntry,
  emitBuildEvent,
  type BuildAppliedData,
  type BuildEvent,
  type BuildEventSinks,
  type BuildRolledBackData,
} from "./events";
export {
  bindPolicyFromManifest,
  loadManagedPolicyAtBoot,
  policyPublicKey,
  readPolicyPackage,
  resolvePolicyPackagePath,
  type PolicyLoadResult,
} from "./policy-load";
export {
  POLICY_PROVIDER,
  enforcedPolicy,
  readOnlyPolicy,
  verifyPolicyPackage,
  type ManagedPolicyState,
  type PolicyFailureReason,
  type PolicyVerifyResult,
  type VerifiedPolicy,
} from "./policy";
export {
  getActiveManagedPolicy,
  isManagedPolicyReadOnly,
  managedConfigWriteRejection,
  managedModelAllowed,
  managedModelRejection,
  managedToolVerdict,
  resetActiveManagedPolicy,
  setActiveManagedPolicy,
  toolVerdictFor,
  type ToolPolicyBlock,
} from "./policy-runtime";
export {
  applyConfigProfileAtBoot,
  findProfileFile,
  formatProfileIssues,
  loadProfileLayers,
  profileCandidates,
  readProfileLayers,
  type BootProfileResult,
  type LoadedProfileLayers,
} from "./profile";
export { readBuildManifest, parseBuildYaml } from "./schema";
export {
  buildManifestCandidates,
  bundledEditionCandidates,
  findBuildManifest,
  findBundledEditionJson,
  loadBundledEditionAtBoot,
  loadEditionSetsAtBoot,
  readEditionArtifact,
} from "./sets";
export { checkBuildManifest, validateBuildManifest, type CheckedBuild } from "./validate";
export {
  canonicalJson,
  computeRevision,
  isVersionCompatible,
  layerFingerprint,
  orderedLayers,
} from "./revision";
export {
  BUILD_ORIGINS,
  BUILD_POLICY_PROVIDERS,
  BUILD_SOURCE_SCHEMES,
  type BuildCatalog,
  type BuildDescribeView,
  type BuildIssue,
  type BuildIssueCode,
  type BuildLayerView,
  type BuildManifest,
  type BuildModuleEntry,
  type BuildOrigin,
  type BuildPatchLayer,
  type BuildPolicy,
  type BuildPolicyProvider,
  type BuildResolvedSetsView,
  type BuildSourceScheme,
  type BuildToolEntry,
  type BuildValidationReport,
} from "./types";
