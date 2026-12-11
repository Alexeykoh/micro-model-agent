/**
 * Классификация ошибок OpenAI-совместимого провайдера по телу ответа.
 * Вынесено из `openai-compat.ts` (правило 6).
 */

/** Классификатор ошибок провайдера по телу: `"context_length"` только при явном
 *  превышении контекста, иначе `undefined` (fail-open — неверная классификация
 *  ведёт к агрессивному поведению). */
/** AQC-7: сетевые причины, которые безопасно повторить до первого чанка. */
export function isTransientNetworkFailure(message: string): boolean {
  return /unable to connect|socket connection was closed|socket hang up|fetch failed|connection reset|connection refused|econnreset|econnrefused|etimedout|enotfound|network/i.test(
    message,
  );
}

export function classifyProviderError(errorText: string): string | undefined {
  if (!errorText) return undefined;
  const re =
    /(context (?:length|window|size)|maximum context|max(?:imum)? (?:number of )?tokens|too many tokens|input is too long|prompt is too long|reduce the length|exceed[s]? .{0,30}context)/i;
  return re.test(errorText) ? "context_length" : undefined;
}
