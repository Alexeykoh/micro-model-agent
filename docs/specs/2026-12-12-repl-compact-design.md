# REPL Compact Redesign — spec

Дата: 2026-12-12. Ветка: `feat/repl-compact-redesign`. Макет: `http://127.0.0.1:7340/`.
Целевая версия: **0.26.7**.

## 1. Проблема

Стартовый баннер REPL — 9 строк + 6 строк WARN про плагины + 2 строки про апдейт/провайдеры (см. скрин PowerShell 5.1). На `cmd.exe 25 строк` это ~60% высоты до первого `Вы [auto]:`. Лента тулов — 16 однотонных `◇` без группировки, длинные пути и `regex parse error` топят ответ. Промпт `Вы [auto]:` неочевиден, `Shift+Enter` ломается в `cmd/powershell`.

Канон: `docs/design/ui/STYLE.md` — quiet by default, один глиф `◇`, без boxed-панелей. `docs/agents/tools.md`, `observability.md` — fail-open с записью.

Исследование (интернет, 2026-12-12): Claude Code / hey / jan / dsh-cli / BubbleTea — общий паттерн: todo-чеклист `☐/◐/✔`, reasoning dim + `Ctrl+O`, вопрос как селектор (Up/Down+Enter, Esc-назад, Ctrl+C-отмена), approve `y/n` без Enter, `prompts per task < 5`, запись `session.jsonl`.

## 2. Решение (только терминал, ANSI 16, без новых зависимостей)

1. **Баннер 9 → 1 строка.** `bannerRows()` → новая `compactBannerRow()`: `◇ dev · opencode-go/deepseek-v4.1-flash · 1.0M · 0 сообщ. · ses_xxx… [live] [+2 оффлайн] [апдейт …] /status`. Полные детали — только `/status`, варнинги — только `/doctor`. WARN про плагины (`Загружен плагин / пропущен уже новая ×6`) с `warn` → `debug`.
2. **Тулы → группы.** `Renderer.toolStart/toolEnd` — перед пачкой одного шага `── шаг N · K действий · Tms · ctx +N ──`, строки `├─/└─ ◇ <имя> <короткий путь> ✓/✗ <ms>`. Пути до 48 симв. (`…/react-19-3`), ошибка в одну строку `· см. /verbose`.
3. **Промпт.** `inputPrompt()` — `Вы [auto]:` → `›` синим + хинт-строка `[↵] отправить [Shift+↵] строка [Ctrl+R] поиск [Ctrl+K] сессии [Esc] стоп […] многострочный`.
4. **Состояния (уже есть, только стиль):**
   - план: `formatPlanChecklist()` + шапка `── план N/M ──`, активный шаг жёлтым;
   - reasoning: `renderer.reasoning()` dim + сворачивание, `── thought 2.7s · Ctrl+O ──`;
   - вопрос: `prompt-io formatMenu` — `?` + `↑↓/Enter`, `Recommended` первым, `Своё: _`, Esc-назад;
   - approve: `y/n` без Enter, Esc=deny, дифф обрезан;
   - ссылки: `md-inline` резка 80 симв., OSC-8 где можно;
   - картинка: `[img WxH · KB] ✓ attached`, без бинарника;
   - ошибка: `✗ <msg> · см. /verbose`.
5. **Контраст.** Только 16 ANSI: серый мета, белый ответ, cyan имена тулов, жёлтый pill. Проверка на светлой теме PowerShell ISE.

## 3. Файлы

- `src/cli/repl-banner.ts` — `bannerRows` compact + `printBanner` 1 строка; WARN→debug в `modules/*/index` где старт (`updater`, `plugins` — только перечисление, без смены логики).
- `src/ui/renderer.ts` — group-head по шагу, `├─/└─`, truncate 48, `planBlock` шапка.
- `src/ui/plan-view.ts` — шапка `── план`, без смены формата строк (гейты держат).
- `src/cli/repl-prompt.ts` — `inputPrompt` `›` + хинт в `repl.ts`/`repl-start.ts` футер.
- `src/tools/prompt-io.ts`, `src/ui/md-inline.ts` — без смены логики, только тексты (если надо).
- Тесты: `tests/cli-repl-compact.test.ts` (новый) — banner 1 строка, group-head, truncate, prompt `›`; обновить снапшоты `tests/cli/*` если поплывут.

## 4. Гейты и DoD

- `bun test tests/cli-repl-compact.test.ts tests/cli/ tests/arch` — зелёные;
- `bun run typecheck`, `bun run lint` — зелёные; file-size ≤300, `no-direct-console` не нарушен;
- живой прогон `echo /status | bun run src/cli/main.ts` + `echo привет | bun run src/cli/main.ts` — баннер 1 строка, группы видны;
- `session.jsonl` формат не меняется (INV-13), контракт плагинов не меняется — спека UI-only.
