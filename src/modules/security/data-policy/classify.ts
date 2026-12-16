/**
 * Классификатор: сводит находки всех детекторов в неперекрывающийся набор.
 * При пересечении приоритет: secret > path > machine/env > pii (длиннее/увереннее
 * выигрывает при равном приоритете).
 * Детектор base64-обёртки (бывший долг `encoded-value-bypass`) живёт в
 * `detectors/encoded.ts`: матчим исходный текст, а base64 разбирает отдельный
 * детектор по каноническим блокам.
 */
import type { PolicyContext } from "./context";
import type { DataClass, DataPolicyConfig, Finding } from "./types";
import { DEFAULT_DATA_POLICY } from "./defaults";
import { detectPaths } from "./detectors/paths";
import { detectMachine } from "./detectors/machine";
import { detectSecrets } from "./detectors/secrets";
import { detectPii } from "./detectors/pii";
import { detectEncoded } from "./detectors/encoded";
import { detectJoined } from "./detectors/joined";
import { detectFieldText } from "./detectors/fields";
import { detectCustomRules } from "./detectors/custom";
import { detectTerms } from "./detectors/terms";

const PRIORITY: Record<DataClass, number> = {
  secret: 5,
  path: 4,
  machine: 3,
  env: 3,
  "file-content": 3,
  pii: 2,
};

/** Отсортировать и снять перекрытия (детерминированный выбор победителя). */
export function dedupe(findings: readonly Finding[]): Finding[] {
  const sorted = [...findings].sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    const pa = PRIORITY[a.dataClass];
    const pb = PRIORITY[b.dataClass];
    if (pa !== pb) return pb - pa;
    const la = a.end - a.start;
    const lb = b.end - b.start;
    if (la !== lb) return lb - la;
    return b.confidence - a.confidence;
  });

  const accepted: Finding[] = [];
  for (const f of sorted) {
    if (accepted.some((a) => f.start < a.end && a.start < f.end)) continue;
    accepted.push(f);
  }
  return accepted.sort((a, b) => a.start - b.start);
}

/** Классифицировать текст: все находки, неперекрывающиеся, по возрастанию позиции. */
export function classify(
  text: string,
  ctx: PolicyContext,
  config: DataPolicyConfig = DEFAULT_DATA_POLICY,
): Finding[] {
  if (!text) return [];
  const all: Finding[] = [
    ...detectCustomRules(text, config.customRules),
    ...detectTerms(text, config.sensitiveTerms),
    ...detectSecrets(text),
    ...detectFieldText(text, config),
    ...detectPaths(text, ctx),
    ...detectMachine(text, ctx),
    ...detectPii(text),
    ...detectEncoded(text, ctx),
    ...detectJoined(text, ctx),
  ];
  return dedupe(all);
}
