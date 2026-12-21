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

## Заметка про доступ к провайдеру

В `opencode` v2 subscription `opencode-go` ходит OAuth-токеном аккаунта (Responses API / websocket). В `mma` 0.27.1 провайдер `opencode-go` использует OpenAI-совместимый `/zen/go/v1/chat/completions`; тот же OAuth access token принимается и там (проверено), поэтому в изолированный конфиг `mma` подставляется он, а не просроченный API key из `~/.mma`.
