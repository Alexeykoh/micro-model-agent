/** Публичный экспорт evidence-модуля: порт, индекс, store, ранкинг, lifecycle. */
export { buildEvidenceIndex } from "./indexer";
export { EvidenceStore, makeHandle } from "./store";
export type { EvidenceStoreOptions } from "./store";
export { queryEvidence } from "./query";
export { createEvidencePort, evidencePort, evidenceStore } from "./api";
export { EVIDENCE_MODULE_META, evidenceModuleDef } from "./module";
