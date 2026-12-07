# Карта ответственности гейтов (INV-22)

Живая карта: кто именно решает, что ход завершён, а кто только поставляет улики.
Норматика: [architecture v2](../specs/2026-10-12-architecture-v2-design.md) (INV-22, включая
расширение про единый вердикт) · [схемы петли](../specs/2026-10-12-architecture-v2-schematics.md) ·
[гейты](./gates.md) · [зачем это нужно](../development/2026-11-19-harness-borrow-matrix.md).

Документ не меняет контракт: он фиксирует существующую ответственность и ставит гвард на
появление второго пути проверки до того, как в волне P1 будет добавлен persistent Goal.

## Единый путь

Один ход идёт через `src/core/agent/loop-run.ts`:

```
итерация с тулами → Observe/ToolExecutor.execute() → следующая итерация
итерация без тулов → runFinalGates(): hallucination → critic → audit → принять/переспросить
исчерпание/остановка → runForcedFinal(): critic → audit → записать ответ
```

`runFinalGates` определён один раз (`src/core/agent/loop-gates.ts`) и вызывается один раз
(`src/core/agent/loop-run.ts`); `runForcedFinal` — тоже один вызов оттуда. Гейты вызываются
только в этих двух файлах. `AuditGate.start()` в `loop-setup.ts` (`onBeforeVerify`) лишь
перекрывает дорогой аудит с ожиданием критика: вердикт по-прежнему применяется в
`AuditGate.evaluate()` **после** решения критика. Это параллелизм работы, а не второй путь
принятия решения.

## Кто за что отвечает

| Слой | Владелец | Вход | Решение | Не делает |
| --- | --- | --- | --- | --- |
| Проверка галлюцинаций | `HallucinationGate.evaluate()` (`src/core/agent/hallucination-gate.ts`), вызов в `loop-gates.ts` | финальный текст, заявления об успехе, состояние файлов | `block` / `warn` / `retry` / `exit` / `accept` | не закрывает шаги плана и не оценивает выполнение цели |
| Critic | `CriticGate.evaluate()` (`src/core/agent/critic-gate.ts`), вызовы в `loop-gates.ts` и `loop-final.ts`; провайдер — `modules/critic` | evidence-pack: задача, план, тулы хода, текст ответа | `pass` / `retry` / `degraded` | не пишет `finalAnswerAccepted`, не запускает свои тесты/tsc как авторитет; read-only тулы идут через `ToolExecutor` |
| Audit | `AuditGate.evaluate()` (`src/core/agent/audit-gate.ts`), вызовы в `loop-gates.ts` и `loop-final.ts`; шов `finalAudit` / `prepareFinalAudit` / `commitFinalAudit` объявлен в `src/core/agent/deps.ts`, вайринг — `src/core/bootstrap/agent-phase.ts` / `session-runner-wiring.ts`, реализации — `src/modules/execution/module.ts`; `final-audit.ts` даёт `computeFinalAudit` / `applyFinalAuditEffects` / `runFinalAudit` и типы `PreparedAudit` / `AuditEffects` | план, файлы, tests, typecheck, pending-шаги | `pass` / `reject` / `exhausted` | не меняет порядок гейтов; эффекты применяет только при принятом вердикте (S17) |
| Verify шага | `StepVerifier` и тул `verify` (`src/modules/execution/verifier.ts`) | префиксы критериев: `file-exists:`, `file-modified:`, `substring-in-file:`, `command-exit-0:` | улика о конкретном шаге плана | не принимает и не отклоняет ход, не задаёт retry-бюджет финала |
| Goal (H05, каркас влит 2026-12-07; команда `/goal` — волна 2) | `src/modules/execution/goal-verifier.ts`, **поставщик улики** в шов `finalAudit` | цель между ходами из план-хранилища, критерии, артефакты | `goal_verifier_degraded` / улики о невыполненных критериях | не вызывает `*.evaluate()` гейтов, не пишет `finalAnswerAccepted`, не меняет `stopReason`, не создаёт свой `continue`/`break` и свой вердикт принятия |

Прогоны `test` / `typecheck` — не префиксы критериев шага: их запускает `runFinalAudit`
через `audit-runners`; `success_criteria:` тоже не префикс. Улика шага (`StepVerifier`) и
прогон аудита — разные уровни, и вторая не подменяет первую.

Принятие ответа — одна точка: после audit-вердикта `pass` в `loop-gates.ts` (или записи в
`loop-final.ts`). `finalAnswerAccepted = true` допустимо только в трёх местах: быстрый выход
hallucination-gate, принятие в loop-gates и запись в `turn-output.ts`. Деградация каждой
проверки обязана оставить сигнал в сессии (INV-15): `critic_error`, `testNote`/`typecheck`
аудита, `goal_verifier_degraded` у будущего Goal — не «проверено», а «проверить было нечем».

## Как подключить persistent Goal, не сломав карту

1. Цель хранится в существующем план-хранилище; новый формат `session.jsonl` или ключ конфига
   требует спекы по AGENTS.md §2 — в этой задаче его нет.
2. Goal-верификатор живёт в `src/modules/execution/`, не импортирует `core/agent/loop-*`,
   не добавляет фазу в `INIT → THINK → OBSERVE → VERIFY → OUTPUT` и не вызывает гейты.
3. Его результат попадает в `finalAudit` как ещё одна улика (pending-критерии/отсутствующие
   артефакты); финальное слово остаётся за `AuditGate`.
4. Цель не закрывается словом модели: только подтверждённая улика. Отказ/деградация —
   fail-open с диагностикой `goal_verifier_degraded`, а не молчаливый `pass`.
5. Если понадобится новый гейт — сначала обновить эту таблицу и allowlist'ы гварда, затем
   код. Обход гварда remove/ignore — признак второго пути, а не решения.

## Гвард

`tests/arch/single-verification-path.test.ts` проверяет:

- любой `.evaluate(` в файле, связанном с контрактом гейта (импорт `audit/critic/hallucination-gate`,
  тип или создание гейта), — только в `loop-gates.ts` / `loop-final.ts`; при этом
  порядок цепочек `hallucination → critic → audit` и `critic → audit` проверяются отдельно;
- `finalAnswerAccepted = true` только в трёх перечисленных файлах, `stopReason =` и
  `recordFinalAnswer(` — только в разрешённых writer'ах петли;
- шов `finalAudit` и `new AuditGate()` — только в ядре/бутстрап-вайринге;
- файлы с Goal-верификатором не содержат решений о завершении хода — в том числе через
  переименованные поля (`this.audit.evaluate()`), `kind: "break"|"continue"|"return"`;
- на синтетическом примере со вторым путём сканер **падает**, а на легитимном
  поставщике улики — проходит.

Гейт входит в `bun test` и `bun run quality` (`tests/arch`).
