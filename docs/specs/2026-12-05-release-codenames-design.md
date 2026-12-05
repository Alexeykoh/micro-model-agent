# Кодовые имена релизов (release codenames)

Дата: 2026-12-05 · Ветка: `feat/release-codenames`

## Контекст

Версии MMA — `0.x.y` (бета). Помимо номера версии релиз получает запоминающееся
кодовое имя, как у macOS (`Golden Gate`, `Sequoia`). Первый такой релиз — `0.26.6`
с именем `Service way`. Имя — подпись, а не контракт: оно не влияет на совместимость,
enforcement или парсинг версии.

## Решение

### Единый источник правды

Новый core-модуль `src/core/release-codenames.ts`:

- `RELEASE_CODENAMES: Readonly<Record<string, string>>` — реестр `версия → имя`.
  Ключ — точная версия из `package.json` без префикса `v`.
- `getReleaseCodename(version: string): string | null` — точное совпадение;
  для неизвестной версии возвращает `null` (подпись не показывается).

Модуль не имеет зависимостей от модулей/конфига и читается в рантайме, как
`readMmaVersion()` (правило №12: не статический импорт версии в бандл).

### Формат подписи

Единый формат во всех поверхностях: `mma 0.26.6 "Service way"`. В атрибуте
`title` веб-футера: `micro-models-agent 0.26.6 — Service way`. Кавычки отделяют
коднейм от номера версии. Если коднейма нет, вывод остаётся прежним (`mma 0.26.6`).

### Поверхности

1. `src/core/environment.ts` — строка `Environment: …` и строка `mma doctor`
   (там уже выводится `mma <version>`).
2. `src/cli/commands.ts` — аргумент `.version(...)` для `mma --version`.
3. Web UI: `src/core/host-state.ts` добавляет аддитивное поле `codename` в
   снапшот хоста (SSE) → `assets/js/feed/git-badges.ts` передаёт его в
   `renderFooter` → `assets/js/footer.ts` рисует внутри `.ws-ver`.
4. `CHANGELOG.md` — заголовок секции `## [0.26.6] - 2026-12-05 — "Service way"`
   с короткой строкой-фокусом. Регекс `changelog-reader.ts` (`^## \[x.y.z\]`)
   продолжает совпадать: коднейм идёт после даты.

### i18n

Коднейм — имя собственное, не переводится. Разделитель `·`/кавычки не требуют
локальных ключей, поэтому словари `en.json`/`ru.json` не меняются.

## Границы

- Не трогаем `readMmaVersion()`, формат `session.jsonl`, конфиг и точку enforcement.
- Не показываем коднейм для версий, которых нет в реестре (будущие релизы без имени).
- Не добавляем коднейм в `user-agent`, health/OpenAPI и прочие машинные контракты —
  там нужен чистый номер версии.

## Тесты

- `tests/release-codenames.test.ts`: реестр отдаёт `Service way` для `0.26.6`,
  `null` для неизвестной версии и для `v0.26.6` (префикс не нормализуется).
- `tests/webui-workspace-footer.test.ts`: коднейм в `.ws-ver` и в `title`;
  без коднейма разметка не меняется.
- Целевой прогон: `bun test tests/release-codenames.test.ts tests/webui-workspace-footer.test.ts`
  и `bun run quality`.
