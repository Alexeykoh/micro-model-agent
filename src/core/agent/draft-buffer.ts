/**
 * Буфер финального черновика (`ui.draftMode: "after-review"`).
 *
 * По умолчанию (`after-review`) чанки копятся здесь, пока гейты
 * (hallucination → critic → audit) не примут ответ: на отказе буфер
 * выбрасывается без `retract`, на accept — отдаётся одним куском. Промежуточная
 * нарация перед вызовом тулов сбрасывается сразу, иначе пользователь видел бы
 * пустой ход во время работы инструментов. В режиме `live` текст уходит в UI
 * сразу, ещё до вердикта — он оставлен как явный opt-out.
 */
export type DraftMode = "live" | "after-review";

import type { ChunkKind, OnChunk } from "../types";

export interface DraftSink {
  /** Текст LLM: в `live` уходит сразу, в `after-review` копится. */
  onText?: (chunk: string) => void;
  /** Показать накопленное; `kind` — `"narration"` перед тулами, иначе ответ. */
  flush(kind?: ChunkKind): void;
  /** Выбросить накопленное (гейт отклонил кандидата). */
  discard(): void;
}

/** Создаёт буфер; `live` — прозрачная обёртка над `onChunk`. */
export function createDraftSink(
  onChunk: OnChunk | undefined,
  mode: DraftMode | undefined,
): DraftSink {
  if (mode !== "after-review") {
    return {
      onText: onChunk,
      flush: () => {},
      discard: () => {},
    };
  }
  let chunks: string[] = [];
  return {
    onText: onChunk
      ? (chunk) => {
          chunks.push(chunk);
        }
      : undefined,
    flush: (kind) => {
      const text = chunks.join("");
      chunks = [];
      if (text) onChunk?.(text, kind);
    },
    discard: () => {
      chunks = [];
    },
  };
}
