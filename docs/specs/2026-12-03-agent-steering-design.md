# Steering: подмешивание сообщения пользователя в текущий ход агента

- Дата: 2026-12-03
- Статус: дизайн согласован, реализация по волнам
- Связанная спека: [очередь, `display` и SSE](./2026-12-02-webui-plugin-ui-sse-design.md)

## 1. Проблема

Сейчас сообщение, отправленное во время хода, всегда попадает в per-session FIFO
очередь (`POST /api/message` → `202 {queued}`) и выполняется **отдельным следующим
ходом** после `turn_end`. Поле `display: "strip" | "chat"` меняет только то, где
сообщение видно, пока ждёт: строка над композером или pending-блок в ленте. Ни один
из режимов не подмешивает текст в уже идущий ответ.

Существующий «Запустить сейчас» (`POST /api/queue/start`) решает другую задачу:
он повышает сообщение в голову очереди и **прерывает** текущий ход через
`interruptSlot`. Это lossy: промежуточные результаты текущего ответа отбрасываются.

Требуется поведение как в opencode: пользователь видит свою правку в чате сразу,
а модель учитывает её **на следующем шаге текущего хода**, не прерывая его.

## 2. Цели и не-цели

**Цели**

1. Сообщение во время хода появляется в ленте сразу и становится частью контекста
   текущего хода на ближайшей безопасной границе.
2. Текущий ход не прерывается: нет `shutdown`, нет `turn_end`, нет второго
   `agent.run()` для подмешанного сообщения.
3. Сообщение не теряется, если ход завершился раньше, чем наступила граница вставки.
4. Один путь хода (INV-22) и один путь вставки в контекст — без второго раннера.

**Не-цели (v1)**

- Steering для REPL, `mma serve` и плагинов: эти поверхности остаются queue-only.
- Отмена уже зафиксированных сайд-эффектов (файловых записей) — для этого есть
  `mma undo`, а не steering.
- Daemon-зеркало SSE `steer`: в v1 daemon не получает эти события.
- Удаление обычной очереди: режим `strip` остаётся.

## 3. Инварианты

| ID | Правило | Гейт |
| -- | ------- | ---- |
| INV-ST1 | Steer-сообщение никогда не попадает в `SlotQueue` и не вызывает `turn_end`/`shutdown`. | `tests/webui-steer.test.ts`, `tests/core/steer.test.ts`, `tests/arch/steer-boundaries.test.ts` |
| INV-ST2 | Инъекция возможна только на границе итерации: после паузы-гейта и перед `runIterationPrologue`, после `runFinalGates` перед `break`, в forced-final перед аудитом. Запрещено внутри `ToolExecutor.execute`/`ToolCallRunner`. | `tests/core/steer.test.ts`, `tests/core/tool-pairing.test.ts` |
| INV-ST3 | Подмешанное сообщение пишется как `role:"user"` через `contextManager.addMessage` и `slog.logUser`, с `history.jsonl` и `session.jsonl`. Не `role:"system"`, не `<system-summary>`. | `tests/core/steer.test.ts`, `tests/arch/session-provenance.test.ts` |
| INV-ST4 | Если ход завершился до инъекции, сообщение переносится в обычную очередь как `strip` с сохранением порядка по `ts`. | `tests/core/steer.test.ts`, `tests/webui-steer.test.ts` |
| INV-ST5 | Инбокс per-session, кап 5, FIFO; переполнение → `429 steer_full`. | `tests/webui-steer.test.ts` |
| INV-ST6 | Ports и типы steering живут в `src/core/api/`; модули не импортируют `core/agent/*` (INV-3/4). | `tests/arch/module-boundaries.test.ts`, `tests/arch/steer-boundaries.test.ts` |

## 4. Архитектура

### 4.1 Компоненты

- `src/core/api/steer.ts` — публичные типы `SendMode = "strip" | "steer"`,
  `SteerItem {id, text, images, ts, sessionId?}`, `SteerPort` (только чтение/подтверждение).
- `src/runtime/run-pool/steer-inbox.ts` — per-session FIFO с капом 5. Методы
  `push`, `shift`, `peek`, `clear`, `size`. Владелец — `RunPool`, рядом с `SlotQueue`.
  Инбокс не пишется в снимок `GET /api/queue`.
- `src/core/agent/deps.ts` — опциональный `steer?: SteerPort` в `AgentDeps`.
  Заполняется при сборке раннера (`src/core/bootstrap/session-runner.ts`).
- `src/core/agent/steer-inject.ts` — новый маленький файл с чистой функцией инъекции
  (контекст + лог + событие). `agent.ts` (282 строки), `loop-run.ts` (272) и
  `turn-run.ts` (300) не разрастаются сверх лимита 300.
- `LoopRunCtx` получает `drainSteered(): Promise<number>` по образцу `waitWhilePaused()`.
  Callback создаётся в `Agent.executeSingleAgentLoop` и замыкается на `contextManager`
  и `SessionLogger` текущего хода.

### 4.2 Поток данных

1. Клиент шлёт `POST /api/message {text, display:"steer", sessionId}`.
2. `parseMessageBody` принимает `steer`; `dispatchTurn` если слот занят, кладёт item в
   `SteerInbox` сессии и отвечает `202 {ok, steered:true, id}` — **без** `queued`.
3. Клиент сразу рисует пользовательский блок с меткой «в ходе».
4. На следующей границе итерации `drainSteered()` забирает items в порядке `ts`,
   пишет их в контекст и лог, эмитит SSE `steer action:"consume"`, снимает метку.
5. Если до границы ход закончился, `Forwarder.onTurnEnd` перед освобождением слота вызывает
   `flushSteerToQueue(sessionId)`: items в порядке `ts` встают в `SlotQueue` как
   `strip`, эмитится обычный `queue add` и `steer action:"fallback"`.

### 4.3 Почему именно граница итерации

`repairToolCallPairing` (`src/core/context/tool-pairing.ts`) закрывает каждый
`assistant(tool_calls)` фиктивным `[Result unavailable]` перед первым сообщением
другой роли и выбрасывает последующие `role:"tool"` как осиротевшие. Инъекция внутрь батча
тулов испортит историю и поднимет ложные счётчики восстановления. В начале
итерации все tool-результаты уже сгруппированы; `getHistoryForEgress` увидит
корректную историю, а `llmProvider.chat()` — уже в следующем вызове того же хода.

Дополнительные точки: после `runFinalGates` перед `break` (иначе правка, пришедшая
во время critic/audit, потеряется) и в forced-final перед аудитом. Если инъекция
произошла в любой из этих точек, цикл возвращает `continue`, как это делает critic.

### 4.4 Fallback и порядок

`SlotQueue` и `SteerInbox` имеют собственные `ts`. При `turn_end` items из инбокса
сливаются с очередью и сортируются по `ts` (стабильно), поэтому более ранняя
очередная строка остаётся впереди более поздней правки. `steer_full` не влияет на
`queue_full` — это разные капы.

## 5. Публичный контракт

### 5.1 `POST /api/message`

```ts
display?: "strip" | "steer";   // "chat" больше не принимается
```

Ответы:

| Ситуация | Ответ |
| -------- | ----- |
| слот свободен | `202 {ok:true, sessionId}` — обычный старт хода |
| занят, `strip` | `202 {ok:true, sessionId, queued, queuedForSession, id, display:"strip"}` |
| занят, `steer` | `202 {ok:true, sessionId, steered:true, id}` — без `queued` |
| переполнение инбокса | `429 {error:"steer_full"}` |
| неизвестный `display` | `400 {error:"bad_display"}` |

`QueuedMessage.display` и `GET /api/queue` остаются `"strip"`-only; `display:"chat"`
удаляется из типов, валидаторов и DOM-логики. Существующие сессии с chat-записями
читаются как `strip` (совместимость на чтение).

### 5.2 SSE

Одно событие:

```ts
{ type: "steer", ts: number, sessionId: string,
  action: "add" | "consume" | "fallback",
  id: string, text?: string, images?: number }
```

- `add` — другие вкладки рисуют блок (для локального отправителя событие избыточно);
- `consume` — снять метку «в ходе»;
- `fallback` — заменить метку на «в очереди» и показать строку в полосе.

Обработчик регистрируется в таблице `src/modules/webui/assets/js/sse.ts`. `SseEvent` уже
открытый тип, транспорт не меняется.

### 5.3 `session.jsonl`

У обычного `type:"user"` появляется опциональное поле `steered: true`. Это
additive-изменение формата, поэтому зафиксировано здесь же; обновляются
`src/modules/session/log-types.ts` и `src/core/session-log-telemetry.ts`. Replay
старых логов работает: поле отсутствует.

### 5.4 HostBridge и границы v1

`HostBridgeSubmitOptions.display` расширяется до `SendMode`, но `HostBridge.submit`
по-прежнему отвергает вызов во время хода. Steer — только через web `/api/message`.
Daemon-контракт и service API в v1 не меняются.

### 5.5 i18n

Удаляются `web.input.send_mode_chat`, `web.input.send_mode_chat_short`.
Добавляются парно в `en.json`/`ru.json`:

- `web.input.send_mode_strip` / `_short` — «сообщение дождётся конца хода» / «в очередь»;
- `web.input.send_mode_steer` / `_short` — «попадёт в текущий ответ на следующем шаге, не прерывая его» / «в ход»;
- `web.input.steering` — метка «в ходе».

Старое значение `localStorage=chat` при чтении мигрирует в `steer` и перезаписывается.

## 6. Поведение UI

- Переключатель в нижней строке композера остаётся на месте; два состояния.
- Во время хода в режиме `steer` кнопка ↑ **отправляет** сообщение, а не прерывает
  ход; прерывание доступно через Esc и подсказку `Esc — stop`.
- Отправка сразу добавляет обычный пользовательский блок в ленту с dim-меткой
  «в ходе» (без чипа «в очереди» и без действий запуска/отмены/правки).
- `steer action:"consume"` снимает метку; `action:"fallback"` переводит блок в
  состояние «в очереди» и добавляет строку в полосу.
- Steer-блок не попадает в pending-zone и не участвует в `drainQueuedTurn`.

## 7. Ошибки и крайние случаи

- Ошибка чтения инбокса — fail-open с записью причины в диагностику (INV-15);
  сообщение остаётся в инбоксе и уйдёт на следующей границе. Ошибка записи лога
  после успешной инъекции — сообщение помечается доставленным, чтобы не
  дублироваться в контексте, причина тоже пишется в диагностику.
- Пользователь отключил localStorage — режим живёт до перезагрузки страницы.
- Несколько steer-сообщений до границы — инъекция в порядке `ts`, каждый со своим id.
- Пауза — инбокс дренируется после `resume()` на первой же границе; `resume()` сам по
  себе по-прежнему не добавляет сообщений (INV-P2).
- Ход завершился между POST и границей — fallback по INV-ST4.

## 8. Тестирование и гейты

- `tests/core/steer.test.ts`: инъекция на границе, отсутствие инъекции внутри батча,
  continue после гейтов, forced-final, fallback по `ts`, кап, лог, пауза,
  неизменность tool-pairing.
- `tests/webui-steer.test.ts`: ack без `queued`, отсутствие записи в очередь и
  `shutdown`, SSE-actions, DOM-состояния, i18n-симметрия, метка в композере.
- Обновляются: `tests/webui-queue-contract.test.ts`, `tests/webui-queue-display-dom.test.ts`,
  `tests/webui-compact-line.test.ts`, `tests/i18n.test.ts`, `tests/webui-i18n.test.ts`.
- Гейты: `bun run quality` (typecheck, frontend, arch, lint, fallow), целевые
  `bun test <файлы волны>`, docs-link-check. Новые инварианты §3 получают гейт
  `tests/arch/steer-boundaries.test.ts` (статическая проверка: инбокс не в
  `SlotQueue`, порт — в `core/api`, модули не тянут `core/agent/*`).
- Живая проверка: настоящий `mma web` в браузере с темой `console`, прогон «агент работает
  → отправить правку → правка видна и влияет на следующий шаг», доказательство в
  `session.jsonl`/скриншоте.

## 9. Волны

| Волна | Ветка | Результат |
| ----- | ----- | --------- |
| 1 | `docs/steering-design` | эта спека + индекс + правка §8 смежной спеки, зелёный docs-link |
| 2 | `feat/steering-core` | `SteerInbox`, порт, drain, инъекция, `tests/core/steer.test.ts` |
| 3 | `feat/steering-web` | POST/SSE/контракт, `tests/webui-steer.test.ts` |
| 4 | `feat/steering-ui` | UI/i18n/тесты, живая проверка в браузере |

Каждая волна мержится в `dev` только после зелёных целевых тестов и `bun run quality`.
Полный `bun test` — только на деплое/релизе.

## 10. Риски

- Модель может завершить ответ до инъекции — смягчается повторной границей после
  финальных гейтов и fallback-ом в очередь.
- Гонка вкладок — решается SSE `add`/`consume` по стабильному id.
- Лимит 300 строк в `agent.ts`, `loop-run.ts`, `turn-run.ts`, `controls.ts`,
  `defaults.ts` — весь новый код в новых файлах.
- Расширение формата `session.jsonl` — совместимо на чтение, но требует пары файлов
  и теста.

## 11. Ссылки

- [Архитектура v2](./2026-10-12-architecture-v2-design.md) — INV-3/4, INV-13/15, INV-22/23.
- [Очередь и SSE](./2026-12-02-webui-plugin-ui-sse-design.md) — контракт `display`, §8.
- [Pause/resume](./2026-11-06-webui-pause-resume-design.md) — INV-P2, граница итерации.
- [Гейты](../agents/gates.md) · [Индекс спеок](./README.md).
