# Плагинный финальный гейт (`onBeforeFinal`) и PFT DoD

Дата: 2026-12-14 · Ветка: `feat/pft-final-gate` · Задача: `B5XLXF`

## Проблема

PFT-задача F3TLCZ сдавалась как «готово» при чеклисте 0/3: агент не сделал
smoke-тест, не обновил статус и не отметил пункты. Текст `DoD: 0/3` в
`tasks.get` модель видит, но не считает ограничением. Текущие хуки
`onBeforeThink`/`onAfterTool` не видят финальный ответ — плагин не может
запретить ложный финал.

## Контракт

```ts
onBeforeFinal?(ctx: PluginHookContext, text: string): string | null | Promise<string | null>;
```

- Вызывается в `runFinalGates` после hallucination/critic/blocking и **до**
  audit/`finalAnswerAccepted`.
- Непустая строка — причина: ход не завершается, в контекст добавляется
  `<system-summary>причина</system-summary>`, аудит/черновик отбрасываются,
  модель получает ещё одну итерацию.
- `null` — не мешать; ошибка плагина изолируется (warn), финал не блокируется.
- Первый непустой ответ выигрывает; остальные плагины не спрашиваются.

## PFT-плагин

- `tasks.get` запоминает контракт сессии: `shortId` + `checklist[{id,title,checked}]`.
- `checklist.update` обновляет пункт в памяти после успешного ответа API.
- `onBeforeFinal`:
  - нет контракта или все пункты checked → `null`;
  - текст содержит `НЕ ВЫПОЛНЕНО` / «не могу выполнить» → `null` (честный
    отказ разрешён);
  - иначе возвращает причину с незакрытыми пунктами и их `id`;
  - после **2** veto причина больше не возвращается (fail-safe от бесконечного
    цикла): финал проходит, но задача остаётся с незакрытым чеклистом.

## Гварды

- `tests/plugins/on-before-final.test.ts` — dispatcher: первый veto, изоляция throw.
- `~/.mma/plugins/press-f-tasks/plugin.test.ts` — veto по чеклисту, снятие после
  `checklist.update`, разрешение `НЕ ВЫПОЛНЕНО`.
- `bun run quality` — typecheck + arch.
