# Landing benchmark: mma vs opencode

Прямое сравнение одной модели (`opencode-go` / `deepseek-v4.1-flash`) в двух харнессах — `mma` и `opencode` — на одинаковых коротких человекоподобных промптах.

## Что делает

- `prompts.json` — три варианта промпта «сделать лендинг велосипедов на React».
- Минимальный прогон для вывода: одна чистая пара `p1-mma` + `p1-opencode` (одинаковый промпт, оба харнесса). Остальные формулировки оставлены в `prompts.json` для расширения выборки при необходимости.
- `run-bench.mjs` — запускает каждый промпт в обоих харнессах в чистой пустой директории, с изолированным конфигом (без глобальных инструкций/скиллов/плагинов):
  - `mma`: `bun run src/cli/main.ts -d <ws> -e <prompt>` с отдельным `MMA_CONFIG_DIR`; модель `deepseek-v4.1-flash`, провайдер `opencode-go`;
  - `opencode`: `opencode run --standalone --model opencode-go/deepseek-v4.1-flash --format json --auto <prompt>` с чистым `OPENCODE_CONFIG_DIR` (только провайдер/модель; глобальные скиллы и web-инструменты отключены, чтобы не уводило в поиск картинок).
- После прогона считает:
  - wall time;
  - число запросов к LLM, токены (prompt/completion/total, кеш);
  - число вызовов инструментов и их распределение;
  - «болтливость»: суммарный объём видимого ассистентского текста и финального ответа (символы/слова);
  - результат: файлы, строки кода, наличие React, статус `bun run build` (при наличии `package.json`).

## Запуск

```bash
bun bench/landing-bench/run-bench.mjs
# или только один прогон:
bun bench/landing-bench/run-bench.mjs --only p1-mma
```

Результаты — `results/<stamp>/<prompt>-<harness>.json`, сводка — `results/<stamp>/summary.{json,md}`.

## Серия надёжности (reliability eval)

Повторяемая серия прогонов `mma` с порогами и воспроизводимым вердиктом:

```bash
# живой прогон: 2 промпта × 2 повтора (дорого — только явной командой, не в CI)
bun run evals:reliability --prompts p1,p2 --reps 2 --timeout-min 15
# план без запуска модели:
bun run evals:reliability --prompts p1,p2 --reps 2 --dry-run
```

- **Флаги:** `--prompts p1,p2` (по умолчанию `p1,p2`), `--reps N` (2), `--timeout-min N` (15),
  `--out <dir>` (`bench/reliability/<stamp>`), `--thresholds <path>`
  (`bench/landing-bench/thresholds.json`), `--force` (перезаписать существующий `out`),
  `--dry-run` (только план).
- **Что делает:** для каждого промпта и повтора последовательно вызывает
  `bench/landing-bench/run-bench.mjs --only <prompt>-mma --stamp <stamp>-<prompt>-r<rep> --force`
  (свежий stamp на прогон, результаты не перезаписывают друг друга), затем агрегирует
  нормализованные прогоны чистым ядром `src/modules/evals/reliability.ts`.
- **Артефакты:** `<out>/summary.json` (нормализованные прогоны + агрегаты overall/по
  `promptId+harness`), `<out>/verdict.json` (без timestamp: `passed`, `failures`, `thresholds`),
  `<out>/summary.md`.
- **Exit code:** `1`, если не выполнен любой порог (включая пустую серию), иначе `0`.
- **Пороги** (`thresholds.json`): `minRuns`, `successRate`, `requireExitZero`,
  `requireBuildOk`, `requireMinFinalAnswer`, `maxP95WallMin`, `maxMedianTokens`,
  `minCacheHitRate`, `maxP95ToolCalls`, `maxVisibleWords`. Cache hit: mma — `cached / prompt`;
  opencode — `cacheRead / (input + cacheRead)`; нет данных — `null` (порог не проходит).
- **Оффлайн-тесты:** `bun test tests/evals-reliability.test.ts` — без сети и модели, входят
  в общую сюиту; живая серия в `quality`/CI не входит.

## Заметка про доступ к провайдеру

В `opencode` v2 subscription `opencode-go` ходит OAuth-токеном аккаунта (Responses API / websocket). В `mma` 0.27.1 провайдер `opencode-go` использует OpenAI-совместимый `/zen/go/v1/chat/completions`; тот же OAuth access token принимается и там (проверено), поэтому в изолированный конфиг `mma` подставляется он, а не просроченный API key из `~/.mma`.
