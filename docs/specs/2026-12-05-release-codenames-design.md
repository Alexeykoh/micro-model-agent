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

- `RELEASES: Readonly<Record<string, ReleaseInfo>>` — реестр `версия → { codename,
  descriptionKey}`. Ключ — точная версия из `package.json` без префикса `v`.
- `getReleaseCodename(version)` / `getReleaseDescriptionKey(version)` — точное
  совпадение; для неизвестной версии `null` (подпись не показывается).
- `formatReleaseVersion(version)` — текстовая подпись `0.26.6 "Service way"`.

Модуль не имеет зависимостей от модулей/конфига и читается в рантайме, как
`readMmaVersion()` (правило №12: не статический импорт версии в бандл).

### Формат подписи

В текстовых поверхностях (CLI, `Environment:`, CHANGELOG) формат единый:
`mma 0.26.6 "Service way"` — кавычки отделяют коднейм от номера версии.

В вебе коднейм — отдельная акцентная пилюля `.ws-codename` рядом с `.ws-ver`:
`mma 0.26.6` + бейдж `Service way`. Пилюля использует язык git-чипов (рамка, фон,
скругление `999px`, `var(--accent)`), чтобы имя читалось как подпись релиза, а не
как часть номера. Подсказка бейджа (`web.env.codename_title`) показывает имя,
версию и **описание релиза** — текст приходит из реестра через ключ i18n
(`web.release.0_26_6`), поэтому переводится вместе с остальным интерфейсом.
Для `0.26.6`: «Акцент делается на улучшение mma serve и внедрение новых возможностей».
Если коднейма нет, вывод остаётся прежним (`mma 0.26.6`, бейджа нет).

### Поверхности

1. `src/core/environment.ts` — строка `Environment: …` и строка `mma doctor`
   (там уже выводится `mma <version>`).
2. `src/cli/commands.ts` — аргумент `.version(...)` для `mma --version`.
3. Web UI: `src/core/host-state.ts` добавляет аддитивные поля `codename` и
   `releaseDescriptionKey` в снапшот хоста (SSE) → `assets/js/feed/git-badges.ts`
   собирает локализованную подсказку и передаёт её в `renderFooter` →
   `assets/js/footer.ts` рисует отдельным бейджем `.ws-codename` рядом с
   `.ws-ver`; стиль — в `assets/styles.css`.
4. `CHANGELOG.md` — заголовок секции `## [0.26.6] - 2026-12-05 — "Service way"`
   с короткой строкой-фокусом. Регекс `changelog-reader.ts` (`^## \[x.y.z\]`)
   продолжает совпадать: коднейм идёт после даты.

### i18n

Коднейм — имя собственное, не переводится. Описание релиза и шаблон подсказки —
пользовательский текст, поэтому живут в `src/i18n/en.json` и `ru.json`
(`web.release.0_26_6`, `web.env.codename_title`) и резолвятся веб-фронтендом
через `t()`. Ключи симметричны — гейт `tests/i18n.test.ts`.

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
