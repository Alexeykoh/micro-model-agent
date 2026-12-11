# Наблюдаемость: сигналы fail-open (INV-15)

> Нормативный источник: [architecture v2 §1.4](../specs/2026-10-12-architecture-v2-design.md)
> (INV-13/14/15). Этот документ — **инвентарь fail-open путей**: мест, где
> подсистема по контракту не блокирует ход после отказа. Каждый такой путь
> обязан оставить в `session.jsonl` отдельный сигнал, иначе «сломался» неотличим
> от «сказал ок» — именно это делало разбор боевых сессий ручным (аудит §5.8).

## Формат

Сигнал — запись `SessionLogEntry` с `type` из списка ниже и полями
`Diagnostic` (INV-14): `source`, `operation`, `errorKind`, `cause`
(обязательна при `errorKind !== "ok"`), `recoverable`. Пишется через
`SessionLogger.logDiagnosticEvent(type, diag)`; `content` = `cause`
(совместимо со старыми читателями Trace).

## Инвентарь

| Сигнал                         | Fail-open путь                                                                                                                                                                                                                                                    | Где                                                                                                                                                                 | Статус         |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| `critic_error`                 | Критик не дал вердикта (verify бросил, вернул `null` или не уложился в бюджет гейта `CRITIC_GATE_BUDGET_MS`) — ход продолжается как `pass`; в ленте `mma web`/CLI это видно строкой `↳ проверка не состоялась · <класс>` (техническая причина — в `critic_error`) | `src/core/agent/critic-gate.ts` (`verifySafely`) → `critic-gate-log.ts` (`logDegraded` → `criticDegradeLine`)                                                       | ✅ реализовано |
| `stall_detected`               | Окно `STALL_WINDOW` набрало `STALL_FAILURES_IN_WINDOW` пакетов с отказом — агент топчется; выдана директива «смени подход»                                                                                                                                        | `src/core/agent/tool-batch.ts` (окно неудач)                                                                                                                        | ✅ реализовано |
| `recovery_attempt`             | Повторная ошибка валидации тула: вызывается recovery-сабагент с компактным свежим промптом (RCV-2)                                                                                                                                                            | `src/modules/recovery/gate.ts`                                                                                                                                      | ✅ реализовано |
| `recovery_result`              | Итог сабагента: исправленный вызов исполнен (`ok`), proposal недоступен (`degraded`) или исполнение упало (`failed`); ход продолжается в любом случае (RCV-4)                                                                                                      | `src/modules/recovery/gate.ts`                                                                                                                                      | ✅ реализовано |
| `tool_attempt`                 | Хендлер тула бросил исключение; результат деградирован в `success:false`, ход продолжается                                                                                                                                                                        | `src/core/agent/tool-batch.ts` (`executeCall` catch)                                                                                                                | ✅ реализовано |
| `verify_error`                 | Верификатор деградировал: `validateSyntax` не проверяет синтаксис (нет `tsc`/проверка неоднозначна); `runTypeCheck`/`runTests` пропущены (нет `tsconfig`/`tsc`/`package.json`/test-скрипта)                                                                       | `src/modules/execution/verifier.ts` (`StepVerifier.onDegrade`) → `ExecutionModule.reportDegrade`                                                                    | ✅ реализовано |
| `admission_degraded`           | Admission результата тула упал (fs/ENOTDIR/path-jail): результат возвращается сырьём, ход продолжается                                                                                                                                                            | `src/tools/admission.ts` (`admitFromContext` catch) → `ToolExecutor.setDiagnosticSink`                                                                              | ✅ реализовано |
| `context_degraded`             | Серия компакций без роста durable-леджера (модель сжимает историю, ничего не узнавая): сигнал вырожденной петли, ход продолжается                                                                                                                                 | `src/core/context/compaction-progress.ts` (`CompactionProgressTracker`) → `ContextManager.setProgressDiagnosticSink` → `context-factory.ts` (`contextDegradedSink`) | ✅ реализовано |
| `hallucination_judge_degraded` | LLM-судья противоречий не ответила (провайдер упал, таймаут, неразборчивый ответ): вердикт вырождается в `pass`, ход продолжается                                                                                                                                 | `src/core/hallucination/llm-judge.ts` (catch в `validate`) → `LLMJudge.onDiagnostic` → `session-phase.ts` / `session-runner.ts` (`admissionDiagnosticSink`)         | ✅ реализовано |
| `goal_verifier_degraded`       | Верификатор цели недоступен/упал по бюджету: улика не собрана, цель не закрывается, ход продолжается без второго вердикта (INV-22)                                                                                                                              | `src/modules/execution/goal-verifier.ts` (`collectGoalEvidence` catch) → `onDiagnostic` → `session.jsonl`                                                          | ✅ реализовано |

### Контракт W0: новые домены (2026-11-05)

Сигналы ниже заведены спекой
[observability gaps](../specs/2026-11-05-observability-gaps-design.md). Тип —
домен отказа, `operation` — место. Реализация идёт волнами W1–W6; колонка
«статус» говорит, что уже покрыто кодом, а не только объявлено.

| Сигнал              | Домен                                              | Где появится                                                              | Статус                                                                                                                   |
| ------------------- | -------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `provider_degraded` | провайдер/транспорт LLM                            | пробы контекста/capabilities/health/preflight, retry, stream fallback     | частично: `provider.context_probe` (`core/agent/provider-phase.ts`); health/preflight — записью в `app.jsonl`            |
| `reasoning_degraded` | запрошенный уровень reasoning не поддержан провайдером (`mechanism ignored` / нет granular-уровней); параметр не отправляется | `core/agent/reasoning-negotiation.ts` → `loop-llm.ts` | ✅ реализовано |
| `provider_failover` | переключение на другого провайдера                 | `providers/factory.ts`, `managed.ts`                                      | ✅ реализовано (`providers/factory.ts`, `failoverDiagnostic`)                                                            |
| `tool_degraded`     | отказ внутри тула (ФС, процесс, скан, изображения) | `tools/*`, `modules/processes`, `security/audit-log`; BC3 — `tools/executor-policy.ts` (`build.policy_tool`) | частично: BC3 блок managed-политики пишется в `session.jsonl`                                                             |
| `session_degraded`  | чтение/подъём сессии                               | `webui/session/*`, `session/store.ts`, runner bootstrap                   | объявлено; чтение сессии в вебе различает `missing`/`unreadable` (`SessionRead`) и отдаёт 500, но без structured-сигнала |
| `module_degraded`   | жизненный цикл модуля                              | `mcp`, `lsp`, `indexer`, `skills`, `memory`, `browser`, `updater`, `plan` | ✅ W6: `plan.restore_startup` (старт), `plan.switch_session`/`plan.forget_session` (REPL) |
| `hook_degraded`     | плагинный хук/загрузка/выгрузка                    | `plugins/dispatch.ts`, `manager-catalog.ts`, `tools.ts`                   | объявлено                                                                                                                |
| `config_degraded`   | конфиг до создания сессии                          | `cli/main.ts`, `config/domains.ts`                                        | ✅ W6: `config.decrypt_domain`, `config.presence_probe`, `config.manifest_probe` (шина вывода, до сессии)               |
| `delivery_degraded` | доставка/ввод                                      | `service/webhook`, `service/question`                                     | объявлено                                                                                                                |
| `ssrf_degraded`     | SSRF-гард деградировал и пропустил                 | `security/dns-guard.ts`                                                   | объявлено                                                                                                                |

Отдельный сигнал исключения хендлера тула — `tool_attempt`
(`tools/executor.ts`, операция `tool.execute`): он эмитится в `catch`
исполнителя, чтобы падение не выглядело как содержательный отказ тула.

### W5: сервис, web, updater, аудит (2026-12-01)

| Операция                                   | Сигнал              | Где                                                     | Поверхность                   | Тест                                                        |
| ------------------------------------------ | ------------------- | ------------------------------------------------------- | ----------------------------- | ----------------------------------------------------------- |
| `service.webhook.deliver`                  | `delivery_degraded` | `service/api/tasks-runner.ts` (`sendWebhook`)           | `session.jsonl` (+ `app.jsonl`) | `tests/service/webhook-delivery-signal.test.ts`             |
| `service.question.expire` / `.evict`       | `delivery_degraded` | `service/runtime/prompt-io.ts` (+ видимая строка `t()`) | `session.jsonl` + SSE `error` | `tests/service/question-expiry-signal.test.ts`              |
| `provider.health_probe` (readiness)        | `provider_degraded` | `service/api/health.ts`                                 | `app.jsonl`                   | `tests/service/readiness-signal.test.ts`                    |
| `provider.models_refresh` (пустой список)  | `provider_degraded` | `runtime/model-cache.ts`                                | `app.jsonl`                   | `tests/webui/model-cache-signal.test.ts`                    |
| `webui.reconfigure_runner`                 | `module_degraded`   | `webui/settings/reconfigure.ts`                         | `app.jsonl`                   | `tests/webui/reconfigure-signal.test.ts`                    |
| `webui.file.read`, `webui.files.read/search` | `module_degraded` | `runtime/file-view.ts`, `webui/file/*-api.ts` (+ `500`) | `app.jsonl`                   | `tests/webui-read-error-status.test.ts`                     |
| `updater.build`, `updater.prune`           | `module_degraded`   | `updater/factory.ts`, `versions.ts` (`logSilent`)       | `app.jsonl`                   | `tests/updater/signals.test.ts`                             |
| `pricing.cost`                             | `provider_degraded` | `pricing/index.ts` (`logStructured`, один на модель)    | `app.jsonl`                   | `tests/pricing-unknown-signal.test.ts`                      |

### W11: аудит тихих catch (2026-12-11)

Закрыты места, где `catch` выглядел как штатное отсутствие. Сигнал — объект
`Diagnostic` (`src/logger/diagnose.ts`) или запись `logSilent` с машинными полями
`source/operation/kind/cause`.

| Операция | Сигнал | Где | Поверхность | Тест |
| --- | --- | --- | --- | --- |
| `service.webhook.dlp_projection` | `delivery_degraded` (blocked) | `service/runtime/webhook.ts` | `session.jsonl` | `tests/service/webhook.test.ts` |
| `indexer.cache.read`, `documents.cache.read` | `module_degraded` (degraded) | `indexer/cache.ts`, `documents/cache.ts` | `app.jsonl` | `tests/modules/indexer/cache.test.ts`, `tests/documents/corpus.test.ts` |
| `indexer.watch.rebuild`, `indexer.watch.start`, `indexer.build.session_start` | `module_degraded` (degraded) | `indexer/watch.ts`, `indexer/module.ts` | `app.jsonl` | `tests/modules/indexer/watch.test.ts` |
| `scheduler.lock.acquire`, `scheduler.lock.check` | `module_degraded` (degraded) | `plugins/scheduler/lock.ts` | `app.jsonl` | `tests/plugin-scheduler-lock.test.ts` |
| `webui.index.refresh`, `webui.live_usage`, `webui.sse.write`, `webui.llm_request.persist` | `module_degraded` (degraded) | `webui/chat/actions-api.ts`, `webui/session/run-agent.ts`, `webui/state-sse.ts`, `webui/session/request-forward.ts` | `app.jsonl` | `tests/webui/failopen-logging.test.ts` |
| `provider.probe.lmstudio`, `provider.probe.fetch`, `provider.context_probe` | `provider_degraded` (degraded) | `llm/provider-context.ts`, `llm/native-context.ts` | `app.jsonl` | `tests/llm/provider-probe-log.test.ts` |
| `provider.preflight.error_body` | `provider_degraded` (degraded) | `providers/preflight.ts` | `app.jsonl` | `tests/modules/providers/preflight-log.test.ts` |
| `llm.stream.parse` | `provider_degraded` (degraded) | `llm/openai-sse.ts` (`SseDebug`) | debug-лог | `tests/llm/sse-bad-json.test.ts` |

`session/checkpoint-io.ts` не пишет сигнал само: оно возвращает `SessionRead`
(`missing` / `unreadable`), и вызывающий обязан различать эти состояния —
`tests/modules/session/checkpoint-io.test.ts`. MCP-исход `isError`/`error` —
не лог, а `success:false` в результате тула: `tests/modules/mcp-tool-result.test.ts`.

Аудит пропущен — отдельного `DiagnosticEvent` нет: запись `audit` со
`status:"skipped"` (`core/agent/audit-gate.ts`), а инфра-сбой тест-прогона —
`audit.testNote="inconclusive: …"` (`execution/audit-test-run.ts`). Тесты:
`tests/modules/execution/audit-skip-signal.test.ts`,
`tests/modules/execution/audit-inconclusive-signal.test.ts`.

### Как подключён `verify_error`

`StepVerifier` получает колбэк `onDegrade(operation, reason)` при создании
(`ExecutionModule` передаёт `reportDegrade`). `ExecutionModule.setDiagnosticSink`
ставит `agent-phase`/`session-runner` (main и каждый раннер) — sink пишет
`verify_error` в свою сессию тем же путём, что `sessionLog.plan`
(`sessionManager.appendLog`). `ToolContext` при этом **не** расширялся: шов
«Agent/раннер → свой `ExecutionModule`» достаточен и не тянет контракт тулов.
Subagent не несёт `ExecutionModule`, поэтому его деградации идут в сессию
родителя через тот же main-модуль.

### Как подключён `context_degraded`

`ContextManager` держит `CompactionProgressTracker` (счётчик серии компакций без
роста durable-леджера). На каждой значимой компакции (`compact`/`compactAdaptive`
через `finalizeCompact`, а также `hard-drop`) трекер получает текущий `size()`
леджера; серия ≥2 без роста эмитит `no-progress`. Sink ставит фабрика
`createContextManager(config, baseDir, sessionManager)`: обе точки bootstrap
(`session-phase.ts` — main, `session-runner.ts` — запиненный sibling раннера)
передают свой `SessionManager`, поэтому запись `context_degraded` попадает в
сессию владельца хода.

### DLP egress к провайдеру (E1, W2)

Слой `security.dataPolicy` редактирует исходящий LLM-вызов в
`SanitizingProvider` (обёртка в `ProviderManager.build()`), поэтому отказ
классификатора не «молчит», а выбирает явную стратегию:

| Событие                                               | Поведение                                                                                                                               | Сигнал                                                                                                                                                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ошибка классификатора при `failClosed: true` (дефолт) | вызов **не уходит**; `chat()`/`filterClient()` бросает `EgressBlockedError` (`name`, `operation: "egress.sanitize"`, `kind: "blocked"`) | `onDiagnostic` → `outcome: "aborted"` → `egress_blocked`                                                                                                                                              |
| Ошибка классификатора при `failClosed: false`         | вызов уходит без редакции (осознанный fail-open)                                                                                        | `onDiagnostic` → `outcome: "passed"` → `egress_degraded`                                                                                                                                              |
| Редакция выполнена                                    | вызов уходит с токенами/масками                                                                                                         | `onDiagnostic` → `outcome: "redacted"`; в журнал сессии — `egress_redacted`, **только** если редакция необратима (класс `secret`): метаданные (счётчик, вид цели), без оригиналов и token id (INV-S4) |
| `security.dataPolicy.enabled: false`                  | kill-switch: guard не создаётся                                                                                                         | —                                                                                                                                                                                                     |

Сигналы `egress_blocked`/`egress_degraded` пишутся в лог активной сессии через
`setEgressDiagnosticSink` (`session-phase.ts` → `egressDiagnosticSink`).

Псевдонимизированные пути/PII в журнал не пишутся: они обратимы (карта токенов
жива до конца процесса) и дали бы запись на каждый вызов LLM. Их счётчик живёт в
бейдже webui (`EgressTurnSummary`, INV-DLP-2). След в `session.jsonl` оставляет
только необратимая редакция — иначе пользователь видит `[SECRET]` в ответе модели
без объяснения.

Диагностика несёт только метаданные (`module`, `operation`, `kind`, `outcome`,
`count`, `cause`) — значений путей/PII в ней нет (INV-D8). Context-log применяет
тот же guard до snapshot'а, поэтому `context.diff` показывает ровно то, что
ушло провайдеру (та же карта токенов, INV-D11).

## Проверенные молчащие `catch` (W10.3)

Fail-open считается не по факту `catch`, а по контракту: подсистема обязана была
что-то сделать, отказ сделал вид, что всё в порядке, и подсистема при этом
**не работает**. Остальные `catch` — разбор недоверенного ввода или
`best-effort` по построению, их молчание не создаёт «мнимое успех».

| Сайт                                                        | Что происходит                                                                                                          | Решение                                                                                                                                                                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/core/bootstrap/provider-phase.ts:65,193,252`           | проба контекста / reasoning упала, возвращается `false`/`null` — то же, что и отрицательный результат                   | ✅ запись добавлена: `logSilent("warn", …)` с причиной в каждом из трёх мест                                                                                                                                   |
| `src/core/hallucination/llm-judge.ts` (catch в `validate`)  | судья не ответила → вердикт `pass`                                                                                      | ✅ `hallucination_judge_degraded` (см. инвентарь)                                                                                                                                                              |
| `src/core/agent/hallucination-claims.ts:26`                 | `getActiveHistory()` бросил → evidence пуст, проверка claim'ов проходит мягче                                           | ✅ запись `hallucination_judge_degraded` через тот же сток детектора                                                                                                                                           |
| `src/core/agent/loop-nudges.ts:25`                          | битый JSON аргументов тула от модели                                                                                    | не fail-open: аргументы и так недоверенный ввод модели, битый JSON — обычный её исход; детекция перфекционизма по нему не обязана срабатывать                                                                  |
| `src/core/hallucination/factual.ts:222`                     | каталог не читается (нет прав/удалён) → индекс неполон                                                                  | не fail-open: индекс **выборочный** по построению (`MAX_INDEXED_FILES`), неполнота индекса не меняет вердикт                                                                                                   |
| `src/core/agent/artifact-resolve.ts:76,83`                  | `stat`/`read` артефакта не удались → тул считается существующим                                                         | не fail-open: путь приходит из уже исполненного `write_file`; отказ чтения означает «нечем проверить», а не «артефакта нет»                                                                                    |
| `src/core/context/ledger-absorb.ts:22`                      | аргументы не сериализуются → в леджер пишется `String(args)`                                                            | не fail-open: деградация записи, а не чтения; данные попадают в леджер                                                                                                                                         |
| `src/core/agent/context-log.ts:122,398,407,447`             | битое значение / недоступный лог / нечитаемый существующий лог                                                          | не fail-open: лог контекста — диагностический, его потеря не меняет поведение петли                                                                                                                            |
| `src/core/environment.ts:136,172,180`                       | нет `package.json` / битая версия / нет каталога браузеров                                                              | не fail-open: окружение **сообщает** отсутствие (`"missing"`, `false`), а не притворяется исправным                                                                                                            |
| `src/core/context/ledger.ts:60`                             | провал записи durable-леджера                                                                                           | долг `ledger-write-diagnostics` в `debt.md`                                                                                                                                                                    |
| `src/core/agent/turn-run.ts`                                | чекпоинт незавершённого хода не удалился → счётчики прошлого хода (стрик молчания, лимит итераций) утекут в следующий   | ✅ диагностика `agent.checkpoint.delete` (`kind: "failed"`, с причиной) в сток `onDiagnostic`                                                                                                                  |
| `src/modules/updater/{install-release,versions,factory}.ts` | уборка после `flip` не удалась: каталог старой версии занят (`runtime/bun.exe`), `tmp` или отброшенный ярлык не снялись | не fail-open: обновление **применено** (факт `installed` + SSE), отказ уборки едет списком `onCleanupDeferred` → `updater.cleanup_deferred` (info/detail), а `pruneStaleVersions` дочищает на следующем старте |

## W6: контекст, план, конфиг, финал хода

Сигналы W6 закрывают места, где отказ подсистемы выглядел как её штатное
отсутствие. Все они пишутся в `session.jsonl` через существующие стоки, кроме
конфига: он читается до создания сессии, поэтому `config_degraded` уходит в
шину вывода (`app.jsonl`/stderr) с машинными полями `signal/source/operation/
kind/cause`.

| Место                                         | Сигнал                                                                 | Что означал бы молчаливый `catch`                                     |
| --------------------------------------------- | ---------------------------------------------------------------------- | --------------------------------------------------------------------- |
| `core/context/ledger.ts` (`load`)             | `context_degraded`, `context.ledger.read`                              | пустой леджер неотличим от непрочитанного durable-файла               |
| `core/bootstrap/startup-plan.ts`              | `module_degraded`, `plan.restore_startup`                              | «плана нет» и «план не восстановлен» неразличимы                      |
| `cli/repl-commands-session.ts`                | `module_degraded`, `plan.switch_session` / `plan.forget_session`       | сессия переключилась, а план остался чужим — без строки пользователю  |
| `core/bootstrap/config-phase.ts`              | `egress_degraded` + `logSilent`, `egress.audit_notifier`/`egress.cert_manifest` | DLP-guard/webhook и манифест сертификаций отключены «молча»  |
| `config/domains.ts`, `cli/main.ts`            | `config_degraded`, `config.decrypt_domain`/`config.presence_probe`/`config.manifest_probe` | нерасшифрованный конфиг/непрочитанный каталог выглядит как «конфига нет» |
| `core/bootstrap/policy-phase.ts`              | `config_degraded`, `build.policy_verify` (source `module:build`)                            | битая/просроченная/подменённая managed-политика молча работала бы как «политики нет» (BC3) |
| `core/agent/compaction.ts` (legacy)           | запись `compaction`, `reason: "skipped_no_reduction"`                  | «компакция не требовалась» и «не смогла ужать» неразличимы            |
| `core/agent/turn-output.ts`                   | `error`, `turn.finalize_without_tools`                                 | пустой форс-финал выглядит как «модель промолчала»                     |

Гейты: `tests/core/ledger-read-signal.test.ts`, `tests/core/plan-restore-signal.test.ts`,
`tests/config/domain-decrypt-signal.test.ts`, `tests/core/config-phase-signal.test.ts`,
`tests/cli/repl-session-plan-signal.test.ts`, `tests/core/compaction-skip-signal.test.ts`,
`tests/core/turn-output-signal.test.ts`.

## Каталог сигнатур (`mma session diagnose`)

Сигнатуры — не события лога, а **патологии**, вычисляемые по нему: разбор
боевой сессии иначе делается руками и не воспроизводится (спека
`2026-10-15-session-diagnose-design.md`). Каталог живёт здесь, а не в `debt.md`:
это сигнатуры, а не долги. Каждая придумана по реальному фиксу.

| kind                    | Что означает                                                      | Источник в `session.jsonl`                                    | Порог                               |
| ----------------------- | ----------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------- |
| `compaction_stall`      | серия компакций подряд (без прогресса леджера)                    | `compaction` в окне 2 мин + `context_degraded`                | ≥ 3                                 |
| `prompt_block_dropped`  | блок промпта не влез в бюджет                                     | `context` → `blocks[].included === false`                     | любое число, группировка по подписи |
| `critic_degraded`       | критика нет/деградировал, ход ушёл как `pass`                     | `critic_error`                                                | ≥ 1                                 |
| `tool_failure_repeat`   | один и тот же тул падает подряд                                   | `tool_result` c `success:false`                               | ≥ 3                                 |
| `security_block_repeat` | модель упирается в одну и ту же стену                             | `tool_result` c `[SECURITY BLOCKED]`, группировка по паттерну | ≥ 2                                 |
| `claim_retry`           | ход уходил в ретрай                                               | `claim_retry` по классу `kind`                                | ≥ 2                                 |
| `gate_stall`            | ход стоял в финальных гейтах после уже доставленного ответа (A15) | `gate_timing` → `duration` + `gates`                          | > 30 000 мс                         |

Пороги живут именованными константами в `src/modules/session/diagnose.ts`
(`thresholds`), чтобы их правка не выглядела как «случайно поменялось поведение».
Проверка: `tests/core/session-diagnose.test.ts` на обезличенной фикстуре
`tests/fixtures/session-diagnose/session.jsonl` (реальная сессия
`ses_mv8h787b_wuu8g1`, давшая четыре фикса) — фикстура обязана дать ≥ 5 видов
сигнатур. Фикстура пересобирается `scripts/build-session-fixture.ts`.

## Что это не чинит

Сигнал сообщает о деградации, но не меняет поведение fail-open: критик по-прежнему
не блокирует агента, а упавший тул по-прежнему даёт failed-результат. INV-15 — про
**различимость**, а не про запрет деградации.

## Проверки

- `tests/critic-gate.test.ts` — `critic_error` пишется при отказе критика (throw и null).
- `tests/session-logger.test.ts` — `logDiagnosticEvent` персистит форму `Diagnostic`.
- `tests/core/compaction-progress.test.ts` — `context_degraded` при серии компакций без роста леджера.

## Taint

- `taint_degraded` — taint восстановлен эвристически при resume (нет метаданных
  прошлой сессии): границы хода по `user`, источник — sentinel `file-content`.
  На внешнем egress такие записи маскируются как `[FILE]`.
  Гвард: `tests/security/taint-t4.test.ts` (T5 спеки `2026-11-02-local-provider-taint-design`).

- `tests/output/source-filled.test.ts` — источник события непуст (INV-13).
