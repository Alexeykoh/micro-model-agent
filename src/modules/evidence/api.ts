/**
 * Реализация `EvidencePort` (спека 2026-12-07, §2): связывает store, индекс и
 * ранкинг. Единственный инстанс живёт в модуле; тул волны 2 будет тонкой
 * обёрткой над `evidencePort.query` и не увидит путей к страницам.
 */
import type { EvidenceIndex, EvidencePort } from "../../core/api/evidence";
import { buildEvidenceIndex } from "./indexer";
import { queryEvidence } from "./query";
import { EvidenceStore, type EvidenceStoreOptions } from "./store";

function portFor(store: EvidenceStore): EvidencePort {
  return {
    ingest(url: string, text: string, hash: string, sessionId: string): EvidenceIndex {
      return store.ingest(buildEvidenceIndex(url, text, hash), sessionId);
    },
    resolve(handle: string, sessionId: string): EvidenceIndex | null {
      return store.resolve(handle, sessionId);
    },
    query(handle: string, sessionId: string, question: string, topK?: number) {
      const index = store.resolve(handle, sessionId);
      return index ? queryEvidence(index, question, topK) : [];
    },
  };
}

/** Порт с собственным store — для тестов и изолированных раннеров. */
export function createEvidencePort(options: EvidenceStoreOptions = {}): EvidencePort & { store: EvidenceStore } {
  const store = new EvidenceStore(options);
  return Object.assign(portFor(store), { store });
}

/** Разделяемый store процесса; очищается в `teardown` модуля. */
export const evidenceStore = new EvidenceStore();

/** Разделяемый порт процесса. */
export const evidencePort: EvidencePort = portFor(evidenceStore);
