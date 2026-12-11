# Аудит LLM-стрима: хвост потока, tool_calls, матч модели, ретраи

> **Статус:** patch-level, без смены публичного контракта. Задача `HPLL1O`.
> **Область:** `src/llm/**`, `src/modules/providers/manager.ts`.

## Проблема

Аудит 2026-12-11 нашёл набор дефектов, каждый из которых делает сбой
неотличимым от штатной работы:

| # | Где | Что |
| --- | --- | --- |
| 1 | `openai-stream.ts` | последний фрагмент SSE без `\n` и хвост `TextDecoder` не разбираются |
| 2 | `openai-sse.ts` | собранные `tool_calls` отдаются только при `finish_reason:"tool_calls"`; при `"stop"`/конце потока вызов теряется |
| 3 | `openai-compat-models.ts`, `provider-context.ts` | матч модели по подстроке: `gpt-4` матчит `gpt-4o`; пустой id матчит первую запись `/models` |
| 4 | `openai-request.ts` | тело retryable-ответа не дренится/не отменяется — висящее соединение перед повтором |
| 5 | `openai-stream.ts` | total-таймер не снимается при ошибке `fetch` |
| 6 | `openai-sse.ts` | `data:` без пробела после двоеточия не распознаётся как SSE-фрейм |
| 7 | `manager.ts` | probe активной модели применяется к чужим записям; `resolveActive` берёт `entries[0]`, а не priority-sort |
| 8 | `openai-stream.ts` | тело ошибки без cap/санитайза; reasoning-only обрыв не уходит в non-stream fallback |
| 9 | `token-cap.ts` | декоратор не пробрасывает reasoning-геттеры |
| 10 | `openai-sse.ts`, `provider-context.ts`, `native-context.ts`, `preflight.ts` | молчаливые `catch` |

## Решение

Правки локальны и не меняют публичные типы (`LLMProvider`, `Chunk`,
`ProviderConfig`) — это поведение разбора и устойчивости.

1. **Хвост потока.** После цикла чтения — `decoder.decode()` (flush) и разбор
   остатка `buffer` тем же `parseStreamLine`. Кадр без завершающего `\n` больше
   не теряется.
2. **tool_calls на финале.** Аккумуляторы отдаются при любом
   `finish_reason`, кроме `"length"` (там `truncationError` объясняет обрезку),
   и в `finalizeStream` — если поток закрылся без `finish_reason`.
   `toolCallAccs.clear()` сохраняет идемпотентность.
3. **Матч модели.** `exact` → `boundary-delimited` (`vendor/model`, `model:tag`)
   в обе стороны; подстрочные совпадения (`gpt-4` ↔ `gpt-4o`) запрещены.
   Пустой запрос — «неизвестно» (`false`), а не первая запись. При нескольких
   кандидатах без точного совпадения — `unknown` (не угадываем).
4. **Дренаж retry-тела.** Перед backoff `response.body.cancel()` в `try/catch`
   с диагностикой; соединение освобождается, повтор не наследует сокет.
5. **Таймер.** `cleanup()` в `catch` вокруг `fetchWithRetry` — общий дедлайн
   не срабатывает после уже обработанной ошибки.
6. **SSE `data:`.** Принимаем и `data: {...}`, и `data:{...}`, и `data:  {...}`;
   `[DONE]` распознаётся во всех формах.
7. **Probe и priority.** `probeCapabilities()` — свойство **активной** модели:
   применяется только к активной записи (`pickFor`, `resolveCapabilities`).
   `resolveActive` без явного `active` берёт первую запись по priority-sort,
   а не `entries[0]`.
8. **Ошибка и reasoning-only.** Тело `!response.ok` режется до 500 символов и
   проходит `sanitizeLogMessageTargeted` (секреты не попадают в текст ошибки).
   Обрыв стрима, где был только reasoning, уходит в non-stream fallback один раз
   (ответа текстом/tool_call ещё не было; дублирования reasoning нет).
9. **token-cap.** Декоратор пробрасывает `reasoningStrategy` и
   `reasoningLevels` 1:1.
10. **Диагностика.** Битые SSE-строки логируются через `debug`; пробы
    (`/models`, native/context) пишут причину в общий `probeDiagnostic`-приёмник,
    который bootstrap подключает к `logger.debug`. Preflight добавляет причину
    нечитаемого тела к тексту ошибки.

## Инварианты

- Поведение при штатном `finish_reason:"tool_calls"` не меняется.
- `finish_reason:"length"` по-прежнему не отдаёт незаконченный tool_call, а
  бросает `truncationError`.
- Любая подавленная ошибка оставляет диагностическую запись.
- Публичные типы не меняются; спека удаляется вместе с закрытием задачи.

## Проверка

- `bun test tests/llm` — новые тесты на каждый пункт падают без фикса.
- `bun run quality`.
