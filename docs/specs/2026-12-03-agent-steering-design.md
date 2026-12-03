# Steering: подмешивание сообщения пользователя в текущий ход агента

- Дата: 2026-12-03 (пересмотр после трёх ревью: инварианты, зависимости, гонки)
- Статус: дизайн согласован, реализация по волнам
- Связанные спеки: [очередь, `display` и SSE](./2026-12-02-webui-plugin-ui-sse-design.md),
  [pause/resume](./2026-11-06-webui-pause-resume-design.md)

## 1. Проблема

Сообщение, отправленное во время хода, сейчас всегда попадает в per-session FIFO
очередь (`POST /api/message` → `202 {queued}`) и выполняется отдельным следующим
ходом после `turn_end`. Поле `display: "strip" | "chat"` меняет только способ показа,
а не момент выполнения. «Запустить сейчас» (`POST /api/queue/start`) решает другую
задачу: он прерывает текущий ход (`interruptSlot`) и теряет его промежуточные результаты.

Нужно поведение как в opencode: пользователь видит правку в чате сразу, а модель
учитывает её на следующем шаге **текущего** хода, не прерывая его.

## 2. Цели и не-цели

**Цели**

1. Сообщение во время хода появляется в ленте сразу и попадает в контекст текущего
   хода на ближайшей безопасной границе.
2. Ход не прерывается: нет `shutdown`, нет `turn_end`, нет второго `agent.run()`.
3. Сообщение не теряется: при любой неудачной инъекции оно уходит в обычную очередь.
4. Один путь хода (INV-22) и один путь инъекции в контекст.

**Не-цели v1**

- Steering для REPL, `mma serve`, daemon и плагинов — только web `/api/message`.
- Отмена уже зафиксированных сайд-эффектов — для этого `mma undo`.
- Инъекция в forced-final и в уже принятый финальный ответ (см. §4.3, §10).
- Daemon-зеркало SSE `steer`.

## 3. Инварианты

| ID | Правило | Гейт |
| -- | ------- | ---- |
| INV-ST1 | Steer-сообщение не попадает в `SlotQueue` **в момент отправки**; единственное исключение — fallback на `turn_end` (INV-ST4). | `tests/core/steer.test.ts`, `tests/webui-steer.test.ts`, `tests/arch/steer-boundaries.test.ts` |
| INV-ST2 | Инъекция только на безопасных границах: начало `while` после паузы-гейта и перед `runIterationPrologue`; внутри `runFinalGates` до `auditGate.evaluate` и до `recordAccepted`. Запрещены `ToolExecutor.execute`, `ToolCallRunner`, forced-final и любая точка с непарными `assistant(tool_calls)`. | `tests/core/steer.test.ts`, `tests/core/tool-pairing.test.ts`, `tests/arch/steer-boundaries.test.ts` |
| INV-ST3 | Подмешанное сообщение — `role:"user"`; сначала пишутся `session.jsonl` и `history.jsonl` с `steered:true`, затем `contextManager.addMessage`; подтверждение (`consume`) только после обеих записей в логи. Не `role:"system"`, не `<system-summary>`. | `tests/core/steer.test.ts`, `tests/arch/session-provenance.test.ts`, `tests/arch/steer-boundaries.test.ts` |
| INV-ST4 | При inability инъекции сообщение переносится в `SlotQueue` как `strip`, с сохранением `id` и `ts` и стабильной сортировкой; при переполнении очереди не выбрасывается. | `tests/core/steer.test.ts`, `tests/webui-steer.test.ts` |
| INV-ST5 | Инбокс per-session: кап 5 элементов **и** 20 МБ суммарно; переполнение → `429 steer_full`, не влияет на `queue_full`. | `tests/webui-steer.test.ts` |
| INV-ST6 | Типы и порт живут в `src/core/api/` и реэкспортируются из `core/api/index.ts`; `src/core/agent/*` не импортирует `runtime/*`; модули не тянут `core/agent/*`. | `tests/arch/module-boundaries.test.ts`, `tests/arch/steer-boundaries.test.ts` |
| INV-ST7 | `take()` — синхронная атомарная операция; между `take()` и записью логов/контекста нет `await`; `confirm(id)` и `release(id)` идемпотентны. | `tests/core/steer.test.ts` |
| INV-ST8 | Внешние поверхности (HostBridge, REPL, service) получают только `strip`; steer включается явным внутренним флагом HTTP-пути. | `tests/webui-steer.test.ts`, `tests/arch/steer-boundaries.test.ts` |

## 4. Архитектура

### 4.1 Компоненты

- `src/core/api/steer.ts` — `SendMode = "strip" | "steer"`,
  `SteerItem {id, clientId, sessionId, text, images, ts}`, `SteerPort`, `SteerEvent`.
  Реэкспорт из `src/core/api/index.ts` — обязателен, иначе модули не могут легально
  импортировать типы (INV-3/4).
- `src/runtime/run-pool/steer-inbox.ts` — per-session FIFO с капом 5 элементов и
  20 МБ. `SteerPort`: `push(item)`, `take(sessionId)` (синхронный atomic claim),
  `peek(sessionId)`, `confirm(id)`, `release(id)`, `clear(sessionId)`. `take` — единственный
  путь удаления; `sessionId` у item обязателен, чтобы раннер сессии A не смог дренировать B.
- `src/runtime/run-pool/pool-steer.ts` — владельческие операции пула: `steerFor(id)`,
  `flushSteerToQueue(id)`, `drop`/`clear`. Вынесено отдельно: `run-pool.ts` уже 300 строк.
- `src/core/agent/steer-inject.ts` — чистая функция инъекции: лог → контекст → confirm → event.
- `AgentDeps.steer?: SteerPort` и `AgentDeps.steerEvents?: (e: SteerEvent) => void`.
  Порт связывается с сессией через `AgentBase.setSteerPort()` (аналог `setClientTz()`)
  из web-пути при старте хода; шаблон раннера (`session-runner-wiring.ts`) остаётся
  без нового обязательного поля.
- `LoopRunCtx` получает `drainSteered(): Promise<number>` и `steerEvents` по образцу
  `waitWhilePaused()`; реализация замыкается на `contextManager`, `slog` и `deps`.
- `src/modules/webui/assets/js/session/steer-send.ts`, `steer-blocks.ts`, `steer-sse.ts` —
  новый UI-код. `composer.ts` (300), `sse.ts` (292), `queue.ts` (286), `app.ts` (299)
  получают только точечные подключения.

### 4.2 Безопасные точки инъекции

1. **Начало `while`** (`loop-run.ts`): после `waitWhilePaused()` и проверки killSwitch,
   до `state.iteration++` и `runIterationPrologue`. Здесь все `assistant(tool_calls)`
   уже имеют свои `role:"tool"` блоки, `repairToolCallPairing` (`src/core/agent/tool-pairing.ts`)
   не создаст фиктивные результаты. Условие: `!shutdown && !finalizeReason && !killSwitch`.
2. **Внутри `runFinalGates`, до `auditGate.evaluate` и `recordAccepted()`**: если
   инъекция что-то забрала, `draft.discard()`, `auditGate.discard?.()` и вернуть
   `{kind:"continue"}` **без** `recordAccepted`/`finalAnswerAccepted`. Никогда не
   перекрывать `gates.kind === "return"` (hallucination block) и не инъецировать после
   принятия ответа — это даёт два финальных текста в одном ходе.
3. **Запрещено**: forced-final (`loop-final.ts` вызывается вне `while` и возвращает
   `boolean` — `continue` там невозможен), любая точка внутри батча тулов, а также
   случай, когда хвост активной истории — непарный `assistant(tool_calls)` (cost-budget
   break). Такие сообщения идут в fallback.
4. Дополнительно: перед инъекцией проверить остаток бюджета итераций; если нового
   вызова модели не будет — оставить item в инбоксе для fallback.

### 4.3 Поток данных

1. Клиент генерирует `clientId`, шлёт `POST /api/message {text, images, display:"steer",
   sessionId, clientId}` и сразу рисует блок с `data-steer-id=clientId` и меткой «в ходе».
2. HTTP-validate принимает `steer`; `dispatchTurn(..., {allowSteer:true})` кладёт item в
   `SteerInbox` и отвечает `202 {ok, sessionId, steered:true, id}` — без `queued`.
   При свободном слоте: `202 {ok, sessionId, steered:false, started:true}` — клиент
   рисует обычный блок без метки.
3. На границе: `take(sessionId)` → логи (`session.jsonl` + `history.jsonl`, `steered:true`,
   `steerId` как ключ идемпотентности) → `addPendingImage`/`addMessage(role:"user")`
   → `persistUserImages` → `logUser(text, refs, {steered:true})` → `confirm(id)` →
   `steerEvents({action:"consume", ...})`. Между `take` и первой записью нет `await`.
4. При ошибке до `confirm` — `release(id)`, отказ от `consume`, typed-диагностика; item
   будет повторен на следующей границе. Повторная запись лога подавляется по `steerId`.
5. Если до инъекции наступил `turn_end`, `Forwarder.onTurnEnd` до `forceRelease` вызывает
   `flushSteerToQueue`: `SlotQueue.insertAll(items)` сохраняет `id`/`ts` и сортирует стабильно;
   эмитится `steer fallback` с тем же id, затем snapshot `queue`, затем `turn_end`.

### 4.4 Fallback и изображения

- Fallback никогда не выбрасывает сообщение. Если основная очередь полна, items всё равно
   вставляются, а событие получает `overflow:true` и typed `delivery_degraded` (INV-15).
- Изображения идут тем же путём, что обычные: `addPendingImage` → `addMessage` →
   `persistUserImages` → `logUser(text, refs, ...)`. Иначе они теряются или прилипают
   к предыдущему сообщению.
- `SlotQueue.insertAll` — новый метод в `src/runtime/run-pool/pool-steer.ts`; существующий
  `enqueue` генерирует новый `qN` и `Date.now()` и для fallback не годится.

### 4.5 Контекст задачи и сжатие

Обычный `addMessage` не обновляет `lastUserTask`, поэтому правка «не Москва, а Минск»
пропадёт при compaction. `steer-inject` явно ставит `lastUserTask = item.text`,
очищает `lastUserFeedback`, **не** вызывает `resetUserTurn()` и не трогает `sessionMission`.
В гейты (hallucination/critic) передаётся составной `effectiveTask = исходный текст +
"\n[правка пользователя] " + последний steer`.

## 5. Публичный контракт

### 5.1 `POST /api/message`

```ts
display?: "strip" | "steer";
clientId?: string;   // дедупликация optimistic-блока у отправителя и в других вкладках
```

| Ситуация | Ответ |
| -------- | ----- |
| слот свободен | `202 {ok:true, sessionId, steered:false, started:true}` |
| занят, `strip` | `202 {ok:true, sessionId, queued, queuedForSession, id, display:"strip"}` |
| занят, `steer` | `202 {ok:true, sessionId, steered:true, id}` — без `queued` |
| переполнение инбокса | `429 {error:"steer_full"}` |
| `display:"chat"` / мусор | `400 {error:"bad_display"}` |

`QueuedMessage.display` и `GET /api/queue` остаются `strip`-only; старые chat-записи
читаются как `strip`.

### 5.2 SSE и снимок

```ts
{ type: "steer", ts, sessionId, action: "add" | "consume" | "fallback",
  id: string, clientId: string, text?: string, images?: number,
  queueId?: string, overflow?: boolean }
```

- `add` — **upsert по `clientId`** для всех вкладок, включая отправителя; повтор не
  создаёт второй блок.
- `consume` — снять метку «в ходе» по `id`.
- `fallback` — переключить блок в «в очереди», привязать `queueId`, добавить строку в полосу.
- Все `steer`-события идут через `Forwarder` и `flushNow()` перед эмиссией, чтобы не
  обгонять буферизованный текст/turn_end.
- Обработчик не использует fallback-ветку `feedForEvent`: если вкладки с этой сессией
  нет, событие игнорируется (восстановление — из снимка/истории).
- `GET /api/steer?sessionId=…` — снимок pending-элементов для boot/reconnect; без него
  сообщение, отправленное до инъекции, исчезает при перезагрузке.

### 5.3 Логи

`steered?: true` и `steerId` добавляются в `type:"user"` событие `session.jsonl` и в
сообщение `history.jsonl`. Файлы: `src/modules/session/log-types.ts`,
`src/core/session-log-messages.ts` (`userEntry`), `src/core/session-logger.ts` (`logUser`),
`src/core/session-log-io.ts` (`userMessage`), `src/modules/session/types.ts`
(`SessionMessage`), читатели `history-api.ts`, `modules/session/export.ts`,
`assets/js/feed/history.ts`, анонимайзер `scripts/build-session-fixture.ts`.
Старые логи без полей читаются нормально.

### 5.4 HostBridge и границы v1

`HostBridgeSubmitOptions.display` остаётся `strip`-only. `steer` доступен только через
HTTP: `parseMessageBody` (`src/modules/webui/util.ts`) → явный флаг `allowSteer` в
`dispatchTurn`. `submitTurnFromHost` и `HostBridge.submit` не создают инбокс; plugin,
daemon и service остаются queue-only.

### 5.5 i18n

Удаляются `web.input.send_mode_chat*`; добавляются парно `en`/`ru`:
`web.input.send_mode_strip[_short]` («сообщение дождётся конца хода» / «в очередь»),
`web.input.send_mode_steer[_short]` («попадёт в текущий ответ на следующем шаге,
не прерывая его» / «в ход»), `web.input.steering` («в ходе»).
Старое `localStorage=chat` мигрирует в `steer` и перезаписывается; при недоступном
хранилище режим живёт в переменной модуля до перезагрузки.

## 6. Поведение UI

- Переключатель в нижней строке композера: `в очередь` / `в ход`.
- Во время хода в режиме `steer` ↑ **отправляет**, Esc прерывает. Решение вынесено в
  `session/steer-send.ts`, чтобы не раздувать `composer.ts`.
- Steer-блок рисуется сразу как обычный пользовательский с dim-меткой «в ходе», без
  чипа очереди и действий запуска/отмены/правки; `consume` снимает метку, `fallback`
  добавляет чип и строку в полосу.
- Блок не уходит в pending-zone и не участвует в `drainQueuedTurn`.

## 7. Ошибки и крайние случаи

- Fail-open: ошибка чтения инбокса/записи лога → `release`, typed `delivery_degraded`
  с `source: core`, `operation: "steer.*"`, `kind`, `cause`, `recoverable`; `consume` не
  эмитится. Пользовательский warn — через SSE/`t()`, не через `Logger.diagnostic`.
- Пауза: steer, принятый до паузы или во время неё, инъецируется на первой границе после `resume()`;
  `resume()` сам остаётся чистым. INV-P2 дополняется явным исключением в
  `2026-11-06-webui-pause-resume-design.md` и `gates.md`.
- shutdown/killSwitch/удаление сессии: извлечённые items возвращаются в инбокс,
  `drop`/`clear` пула чистит инбокс; не создаются новые слоты.
- Несколько steer до границы — FIFO по `ts`; `take` atomic, два параллельных drain не
  дублируют инъекцию.
- forced-final и уже принятый ответ — fallback в очередь (ограничение v1, §10).

## 8. Тестирование и гейты

- `tests/core/steer.test.ts`: инъекция на границе попадает в следующий `llm.chat`;
  нет инъекции в батче/forced-final/при непарных tool_calls; гейты не перекрывают
  `return` и не подтверждают дважды; atomic take/confirm/release; логи до инъекции;
  изображения в провайдере и refs в логе; `lastUserTask` после compaction; кап 5 и 20 МБ;
  инбокс 5 + полная очередь → все доставлены; пауза/shutdown; провенанс.
- `tests/core/tool-pairing.test.ts`: cost-budget break + steer не создаёт `[Result unavailable]`.
- `tests/webui-steer.test.ts`: ack, `400 bad_display` для `chat`, `429 steer_full`,
  нет записи в очередь и `shutdown`, strict SSE, fallback с сохранением id и overflow,
  удаление сессии, снимок `GET /api/steer`, HostBridge-ограничение.
- `tests/webui-steer-dom.test.ts`: upsert по `clientId`, игнор без вкладки, consume/fallback,
  send button в steer режиме, Esc, pending-zone last.
- Обновляются: `tests/webui-server.test.ts`, `tests/webui-auth.test.ts`,
  `tests/webui-queue-contract.test.ts`, `tests/webui-queue-display-dom.test.ts`,
  `tests/webui-queue-dom.test.ts`, `tests/webui-compact-line.test.ts`,
  `tests/webui-assets.test.ts`, `tests/webui-client-tz.test.ts`,
  `tests/session-logger.test.ts`, `tests/core/session-logger-images.test.ts`,
  `tests/i18n.test.ts`, `tests/webui-i18n.test.ts`, `tests/arch/double-honesty.test.ts`
  (шов `SteerPort` + парный реальный тест), `tests/arch/observability-coverage.test.ts`,
  `tests/arch/session-provenance.test.ts`.
- `tests/arch/steer-boundaries.test.ts`: инбокс не в `SlotQueue` на отправке, порт в
  `core/api`, `core/agent/*` не импортирует `runtime/*`, инъекция не импортируется
  `src/tools/**`/`tool-batch*.ts`/`tool-pairing.ts`, нет `systemEntry`/`<system-summary>`,
  инбокс не в `GET /api/queue` projection, файлы ≤300.
- Гейты: `bun run quality`, целевые `bun test`, docs-link-check. `gates.md` получает
  строки для INV-ST2…ST8 или явную ссылку на поведенческий гейт.
- Живая проверка: `mma web` в браузере с темой `console`: агент работает → правка видна →
  влияет на следующий шаг; доказательство в `session.jsonl` и скриншоте.

## 9. Волны

| Волна | Ветка | Результат |
| ----- | ----- | --------- |
| 1 | `docs/steering-design` | спека, индекс, правка смежной спеки, INV-P2, гейты |
| 2 | `feat/steering-core` | `core/api/steer`, инбокс, atomic port, инъекция, fallback, core-тесты |
| 3 | `feat/steering-web` | POST/SSE/снимок, контракт, web-тесты |
| 4 | `feat/steering-ui` | UI/i18n/DOM-тесты, живая проверка |

Каждая волна — отдельная ветка от `dev`, мерж только после зелёных целевых тестов и
`bun run quality`. Полный `bun test` — только на деплое/релизе.

## 10. Ограничения и риски

- Инъекция в forced-final / после принятого ответа не поддерживается: сообщение уходит
  в обычную очередь. Это осознанный v1-компромисс, чтобы не ломать INV-22.
- Очередь и инбокс имеют отдельные капы; fallback может временно превысить кап очереди
  (с диагностикой).
- Файлы на лимите 300: `agent.ts`, `loop-run.ts`, `turn-run.ts`, `composer.ts`,
  `run-pool.ts`, `bootstrap.ts`, `session-runner-wiring.ts`, `session-logger.ts`,
  `app.ts`, `controls.ts`, `defaults.ts` — новый код только в новых файлах,
  подключения точечные.
- Формат `session.jsonl`/`history.jsonl` расширяется; обратная совместимость на чтение
  обязательна.

## 11. Ссылки

- [Архитектура v2](./2026-10-12-architecture-v2-design.md) — INV-3/4, INV-13/15, INV-22/23.
- [Очередь и SSE](./2026-12-02-webui-plugin-ui-sse-design.md) — контракт `display`, §8.
- [Pause/resume](./2026-11-06-webui-pause-resume-design.md) — INV-P2 и исключение для steer.
- [Гейты](../agents/gates.md) · [Индекс спек](./README.md).
