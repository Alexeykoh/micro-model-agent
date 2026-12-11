# Reasoning capabilities: декларативная модель вместо эмпирических проб

**Дата:** 2026-12-08 · **Ветка:** `docs/declarative-reasoning-capabilities` ·
**Статус:** дизайн · **Задачи:** `8OTJEY` (эпик), `GX67CN` (инцидент)

**Заменяет поведение:** INV-R3 из `2026-10-15-reasoning-strategy-design.md`
(проба как гейт) и эмпирику из `2026-11-08-reasoning-off-discovery-design.md` /
`2026-11-10-hosted-reasoning-off-discovery-design.md`. Сами файлы остаются в
индексе как источник INV-R1/R2/R4/R5/R7/R8 и история; новый контракт их
уточняет, а не отменяет.
**Сохраняет:** INV-R1 (стратегия — свойство экземпляра), INV-R2 (единый резолвер
capabilities), INV-R7 (только объявленные уровни), INV-R8 (один механизм для UI и
запросов).

## 1. Проблема

Текущая схема делает эмпирическую пробу **гейтом**: пока
`probeReasoningSupport` не подтвердит механизм, уровень не отправляется и UI
прячет управление. Это ломается на двух классах бэкендов:

1. **Лениентный шлюз.** `opencode.ai/zen/go` отвечает `200` на
   `reasoning_effort:"none"`, но deepseek-v4.1-flash продолжает рассуждать.
   Off-проба трактует `200` как «выключатель есть», support-проба видит
   `off > 0` и возвращает «mechanism ignored».
2. **Always-on модель.** Модель рассуждает при любом уровне, включая `none`.
   Это не «reasoning не поддерживается», но старая проба не умеет отличить
   «нет механизма» от «механизм не выключается».

Живое свидетельство (сессия `ses_mxexdl8u_rygpiinyenuafacf`):

```json
{"type":"reasoning_degraded","operation":"reasoning.negotiate","cause":"mechanism ignored"}
```

При этом reasoning-блоки в ленте есть: модель рассуждает, но MMA считает, что
управлять нечем. В селекторе остаются только `auto/default/none` вместо
объявленных `low/high/max`.

## 2. Как это делают другие агенты

| Агент | Источник истины | Уровни/off/default | Проба сети |
|---|---|---|---|
| Claude Code | модельный каталог: уровни на модель | список уровней, отдельный thinking toggle, дефолт модели, clamp «не ниже» | нет |
| Codex | встроенный model catalog | `model_reasoning_effort`, `default`, `supports` на модель | нет |
| Pi | `models.json` | `reasoning`, `thinkingLevelMap`, `defaultThinkingLevel`, clamp | нет; `compatibility`-флаги вместо пробы |
| OpenCode | models.dev v2 | `capabilities.reasoning {supported, toggle, effort, budget}`, variants | нет, gating на клиенте |

Общий паттерн: **декларация + пользовательский override + clamp**. Живая проба
не является разрешением на работу; максимум — диагностика.

Источники: `code.claude.com/docs/en/model-config`,
`developers.openai.com/codex/config-reference`, `docs.pi.dev/latest/models`,
`opencode.ai/v2/docs/models`.

## 3. Целевой контракт

### 3.1. Структура

Единый вид возможностей (расширение существующего `ModelCapabilities`):

```ts
interface ReasoningCapabilities {
  strategy: "openai-effort" | "template-kwarg" | "prompt-tag" | "none";
  supported: boolean;
  /** Выключатель объявлен: `toggle:true` или `none`/`off` в effort. */
  offSwitch: boolean;
  /** Объявленные сервером уровни; null = не объявлены. */
  levels: string[] | null;
  /** Каталоговый дефолт (не путать с режимом `default`). */
  defaultLevel?: string;
  /** Токенный бюджет, если объявлен; проводная поддержка — отдельная волна. */
  budget?: { min?: number; max?: number };
  /** Поле ответа с рассуждением: reasoning | reasoning_content | reasoning_text. */
  responseField?: string;
}
```

Приоритет слоёв не меняется (INV-R2): `config.modelCapabilities[model]` →
декларация `/models` (или native-проба локального бэкенда) → пресет.

`responseField` берётся из `api.*.compatibility.reasoning_field` записи
`/models`; неизвестное поле не ломает reasoning — остаются три известных.
`offSwitch` — целевое имя; существующее `reasoningOff` сохраняется как
совместимый алиас на время миграции (значение то же).

### 3.2. Инварианты

**INV-R10. Декларация — авторитет.** Если `/models` объявил
`supported:true`, reasoning считается поддержанным независимо от того, что
покажет живой запрос. `supported:false` или стратегия `none` — единственные
случаи, когда управление не применяется. Эмпирическая проба не может отменить
объявление.

**INV-R11. Выключатель только объявленный.** `offSwitch:true` — только при
`toggle:true` или `none`/`off` в объявленном `effort`. Если список объявлен, а
выключателя в нём нет — `offSwitch:false`; `200` на `none` не доказательство.
Если список не объявлен, выключатель неизвестен и `none` не предлагается.

**INV-R12. Уровни не выдумываются.** `levels` — ровно объявленные значения.
Политика и fixed-режим клампятся через `projectLevel`; при `levels === null`
показываются только режимы `auto/default`, а проводное значение выбирает
провайдер/модель. Пустой массив — «уровней нет»; `defaultLevel` подставляет
стартовый уровень, если пользователь не задал `baseline`.

**INV-R13. Диагностика отделена от решения.** Двухординальная проба живёт
только в `mma reasoning verify [--json]`. Она не пишет `probePassed`, не
гейтит `session-start`, не влияет на UI и не кэшируется как вердикт.
`reasoning_degraded` означает «объявление расходится с наблюдаемым», а не
«выключаем reasoning».

### 3.3. Что удаляется/меняется

- `probePassed` перестаёт быть входом резолвера (`ReasoningEffortResolver`).
- Негативный кэш пробы (`reasoning-cache.json`) перестаёт влиять на
  `buildReasoningView.supported` и на выдачу уровней.
- `reasoning-off-cache` остаётся только для диагностики/совместимости; в
  решении не участвует.
- `markReasoningReprobe`/`retryReasoningDiscovery` не нужны для declarative
  endpoint'ов; для локальных cold-start остаётся повтор discovery, но без
  влияния на `supported`.

## 4. Компоненты и поток данных

1. **Discovery** (`src/llm/openai-compat-models.ts`,
   `src/llm/provider-context.ts`) читает `/models`:
   `supported`, `toggle`, `effort`, `default`, `budget`, `compatibility.reasoning_field`.
2. **Резолв** (`src/modules/providers/capabilities.ts`,
   `reasoning-resolve.ts`) сводит override → declaration → preset.
3. **Политика** (`reasoning-resolver.ts`) выбирает уровень и клампит по
   `levels`.
4. **Провод** (`src/llm/request-body.ts`) пишет `reasoning_effort` / kwarg /
   тег; `none` уходит только при `offSwitch`.
5. **Ответ** (`openai-sse.ts`, `openai-completion.ts`) читает
   `reasoning`, `reasoning_content`, `reasoning_text`, затем
   `responseField` из конфига модели.
6. **UI** (`reasoning-view.ts`, `reasoning-status.ts`) показывает объявленные
   уровни, `default` и честную оговорку только при реальном расхождении.

Порядок «объявление → резолв → clamp → провод → парсинг» одинаков для веба,
CLI и сабагентов; второго источника истины нет.

## 5. Ошибки и деградация

- `/models` не ответил — работаем по override/пресету, как сейчас; не
  выключаем reasoning из-за сетевого сбоя.
- Объявлен `supported:true`, но уровень не влияет — принимаем: это то же
  поведение, что у Codex/Pi/OpenCode. Пользователь может задать `default` или
  override.
- Объявлен `levels`, но сервер отвергает значение `400` — одно ретрай-событие
  с `errorKind:"degraded"` и повтор без параметра; проба не «наказывает»
  модель.
- Неизвестное поле ответа — reasoning не теряется: пробуем три известных
  поля, затем `responseField`, затем пусто с диагностикой.

## 6. Тесты и гварды

- `tests/core/reasoning-off-discovery.test.ts` — `effort` без `none/off` →
  `offSwitch:false`; `none`/`toggle` → `true`.
- `tests/core/reasoning-declarative-resolve.test.ts` (новый) — приоритет
  override → declaration → preset, clamp, `defaultLevel`, `levels:null`.
- `tests/llm/reasoning-response-field.test.ts` (новый) — три поля ответа и
  конфигурируемый `responseField`.
- `tests/llm/reasoning-off-probe.test.ts` — проба остаётся, но проверяет
  только диагностику.
- Arch-гвард `tests/arch/reasoning-probe-not-gating.test.ts` (новый):
  `probePassed` не читается в решающем пути; эмпирика импортируется только
  диагностическим модулем/командой.
- Регрессия: `deepseek-v4.1-flash`, `hy4-flash`, `mimo`, LM Studio/llama.cpp.
- Живой прогон: `mma web` показывает `auto/default/low/high/max` для
  deepseek; `session.jsonl` содержит `reasoning_control` с объявленным уровнем.

## 7. Волны реализации

| Волна | Результат | Откат |
|---|---|---|
| 1 | Контракт `ReasoningCapabilities`; резолв без `probePassed`; тесты | вернуть гейт в резолвере |
| 2 | Кэш/негативный вердикт не влияют; discovery/refresh упрощены | вернуть чтение кэша в решающем пути |
| 3 | UI: `defaultLevel`, честные уровни, `responseField`; i18n | вернуть старый `buildReasoningView` |
| 4 | `mma reasoning verify`; замена старых reasoning-спек одной; индекс | команда безвредна, спеки восстановимы из git |

Каждая волна зелёная отдельно: целевые тесты + `bun run quality`, затем merge
в `dev`.

## 8. Риски и границы

- **Не ломаем `session.jsonl`.** Поля `probePassed`/`probeResult` остаются в
  логах для наблюдаемости; меняется только их роль в решении.
- **Cold-start локальных моделей.** Discovery может повториться, но
  `supported` не переключается с `true` на `false` из-за таймаута.
- **Провайдер без объявленных уровней.** UI честно показывает `auto/default`;
  это не регресс, а INV-R12.
- **Вне скоупа:** проводная поддержка `budget` для Anthropic-style API,
  изменение auto-политики (порогов/сигналов), выбор модели.

## 9. Критерии готовности

- `deepseek-v4.1-flash` на opencode-go: `supported:true`, `offSwitch:false`,
  уровни `low/high/max`, селектор и `llm_request` согласованы.
- Ни один старт/свитч не делает сетевой запрос ради «поддержки reasoning».
- `mma reasoning verify` даёт отчёт, но не меняет поведение агента.
- Старые спеки заменены, индекс `docs/specs/README.md` обновлён.
- Живой прогон в браузере и запись `reasoning_control` в `session.jsonl`.
