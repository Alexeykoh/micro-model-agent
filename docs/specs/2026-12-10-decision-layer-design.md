# Слой решений (Jev / System One) — конфиг, клиент, проба

**Статус:** активная. **Задача:** `63CYXX` (`feat/jev-decision-layer`).

## 1. Контекст

Jev (TypeSafe AI, «System One») — модель типизированных решений: запрос несёт
`state` и набор вопросов (`choice` / `noul` / `score`), ответ — значения,
распределения и калиброванный `confidence`. Текст модель не генерирует, поэтому
контракт `LLMProvider.chat()` (`src/llm/provider.ts`) для неё не подходит.

Цель — **опциональный** слой дешёвых решений вокруг LLM: маршрутизация,
проверки, извлечение признаков. В этой итерации поставляются конфиг, клиент и
проба; использование решений в петле агента — отдельная задача.

## 2. Границы

**Входит:** домен конфига `decision`, клиент `src/modules/decision/`,
`POST /api/decision/test`, автопроба при включении, секция/вкладка настроек,
i18n.

**Не входит:** вызовы решений из агента/тулов, daemon-проба (см. §7), эвалы
калибровки.

## 3. Конфиг

Домен `decision` → `<MMA_CONFIG_DIR>/config/decision.json`. Значения — в
`DEFAULTS` (`src/config/defaults.ts`), ключи — `registry-extra-decision.ts`.

| Ключ | Тип | Дефолт | Смысл |
|---|---|---|---|
| `decision.enabled` | bool | `false` | мастер-выключатель; при `false` клиент не создаётся и сетевых вызовов нет |
| `decision.provider` | enum `opencode` / `typesafe` | `opencode` | пресет endpoint'а: OpenCode Zen или upstream TypeSafe AI |
| `decision.endpoint` | string (http/https URL или пусто) | `""` | явный URL; пусто = пресет провайдера (у Zen и TypeSafe разные пути) |
| `decision.apiKey` | string | `""` | Bearer-ключ; при показе маскируется, если непустой (`serializeConfigForWire`; пустой остаётся пустым, чтобы UI не сохранил `***`) |
| `decision.model` | string | `jev-1.14` | пин версии модели; TypeSafe использует `jev-latest` |
| `decision.timeoutMs` | int 1000…60000 | `8000` | таймаут одного запроса |
| `decision.minConfidence` | int 0…100 | `0` | порог для будущих потребителей, в процентах (тип `share` ограничен 5–90%) |

`effects` у ключей пустые: значение читается клиентом в момент вызова,
пересобирать живой рантайм нечего.

## 4. Клиент

`src/modules/decision/` — библиотечный модуль (как `modules/providers`), без
`ModuleHost`/lifecycle: ресурсов и фоновых задач нет.

```ts
decide(config: AppConfig, request: DecideRequest, deps?): Promise<DecideResult>
probeDecision(config: AppConfig, deps?): Promise<DecisionProbeResult>
```

Запрос: `POST <endpoint>` с `Authorization: Bearer <apiKey>`, JSON
`{ model, state, questions }`, где `questions` — **карта** `id → вопрос`:

- `choice` — `{type, instructions?, criteria: {label: описание}}`;
- `noul` — `{type, instructions?}`;
- `score` — `{type, instructions?, criteria: [описание уровня, …]}`.

Ответ нормализуется терпимо: `answers` — объект `id → {type?, choice?, noul?,
score?, confidence?, probabilities?, legend?}`; значения-примитивы тоже
принимаются. У `noul` отдельного `confidence` нет — вероятность и есть ответ.
Таймаут — внутренний `AbortController` (плюс внешний `signal`). Ретраев нет:
проба должна быть дешёвой и честной.

Ошибки: `DecisionDisabledError` (без сети), `DecisionResponseError` со
`status`/`detail` (не-2xx, битый JSON, пустой `answers`), `timeout`,
`unreachable`.

## 5. Проба

`POST /api/decision/test` (локальный `mma web`):

- rate-limit — `allowSetupProbe("<ip>:decision")` (как setup-пробы);
- SSRF — `validateProviderBaseUrl` по **разрешённому** endpoint'у (пресет или явный URL);
- тело не читается, конфиг берётся живой;
- ответ `200 {ok, latencyMs, model?, confidence?, error?}`; невалидный явный
  URL — `400 {ok:false,error:"invalid-base-url"}`.

Автопроба: `POST /api/config {key:"decision.enabled", value:true}` выполняет ту
же пробу (один `noul`) и возвращает `decisionProbe` в теле ответа. **Fail-open:**
неудачная проба не откатывает запись и не блокирует включение — UI честно
показывает причину (как `contextAuto` отдаёт `probed`).

## 6. UI

- Панель Agent → вкладка «Решения» (`panels-agent.ts`), секции
  `agent.decision` (master) и `agent.decision.tuning` в `PANEL_SECTIONS`.
- Кнопка «Проверить» вызывает `POST /api/decision/test` и показывает
  `ok · <ms> · <model>` либо причину отказа.
- Строки: provider, endpoint, apiKey, model, timeoutMs, minConfidence.
- i18n — `src/i18n/en.json` и `ru.json` (ключи `config.key.*`,
  `config.desc.*`, `web.settings.*`, `web.settings.tab_agent_decisions`).

## 7. Ограничения и долг

- **Регион:** и upstream `api.typesafe.ai` (наблюдался `451`), и OpenCode Zen
  (`403 RegionError: This model is not available in your country`) могут быть
  недоступны в отдельных странах. Это отказ провайдера, а не интеграции: проба
  показывает его дословно и остаётся fail-open. Дефолт — OpenCode Zen (тот же
  ключ Console, модели `jev-1.14` / `jev-1.13(-free)`); провайдер переключается
  полем `decision.provider`, явный `decision.endpoint` сильнее пресета.
- **Daemon-режим:** `GET /api/config` отдаёт замаскированный `apiKey`, поэтому
  клиент не может пробовать от себя; маршрут `POST /api/decision/test` в
  daemon-адаптере не обслуживается (404) до появления host-метода. Локальный
  `mma web` — полный путь.
- **Конфиденциальность:** `state` для Jev — данные приложения; проба шлёт
  только `"ping"`. Политику egress для реальных решений определяет будущий
  потребитель.
- **Калибровка:** `confidence` не проверяется; пороги — на данных потребителя.

## 8. Проверки

- `tests/config/decision-keys.test.ts` — дефолты, домен, валидация.
- `tests/modules/decision-client.test.ts` — disabled без сети, успех, не-2xx,
  таймаут, проба.
- `tests/webui/decision-probe.test.ts` — disabled/успех/невалидный URL/rate
  limit, автопроба в `POST /api/config`.
- `bun run quality` — типчек, фронтенд, arch-гейты, линт.
