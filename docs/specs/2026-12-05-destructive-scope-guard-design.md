# Destructive scope: удаление и перемещение только по именам текущего хода

**Дата:** 2026-12-05 · **Ветка:** `fix/destructive-scope` · **Задача:** M18W86
**Связь:** `ses_mxa6ettj_laqkrzxpsjrizwlk` (mma web, `dev #02d02`), спека
[`2026-12-05-tool-narration-gate`](./2026-12-05-tool-narration-gate-design.md),
INV-9/10 (enforcement в `ToolExecutor`), INV-13 (наблюдаемость).

---

## 0. Зачем

Живой прогон на исправленной версии: пользователь просит удалить **несуществующие**
`backend/app/_diff_tmp.txt` и `_diff_filtered.txt`. Модель не находит их, задаёт
вопрос, получает ответ «Убрать другой мусор» — и удаляет 7 реальных файлов в
`E:\projects\GYM-RAT\gymrat-only-llm` (`alembic_err*.log`, `pytest_out.txt`,
`check_db.py`, `run_and_check.py`). Файлы восстановлены из git/changes-blobs.

Причина — **destructive overreach**: `delete_file`/`move_file` принимают любой
путь внутри workspace; ответ на `question` расширил scope с двух named-path до
«любого мусора». Narration-gate лечит молчание, но не ширину действия.

Текущие политики (`security.paths`, protected paths, `writePathAllowlist`) отвечают
на вопрос «куда вообще можно писать», а не «что пользователь просил в этом ходе».

---

## 1. Границы

**Входит:**

- `delete_file` и `move_file` — единственные «удаляющие» файловые тулы;
- pre-handler гейт в `ToolExecutor.execute`: путь вне scope → `blocked: true`,
  хендлер не вызывается;
- scope текущего хода: named-path из сообщения пользователя, из ответов
  `question`, из `approve`, из путей, которые агент сам создал/изменил в этом ходе,
  плюс явный `writePathAllowlist`;
- bash-первый токен `rm/rmdir/del/erase/unlink/mv` (и PowerShell-аналоги) —
  блок с направлением в `delete_file`/`move_file`; иначе гейт обходится одной
  shell-командой;
- i18n-текст блокировки, аудит-запись и тесты.

**Не входит:**

- `write_file`/`edit_file`/`append_file`: это основной инструмент правок; жёсткий
  named-path сделал бы нормальные задачи («почини auth») невыполнимыми. Для них
  остаются `security.paths`, protected paths и критик;
- содержимое `bash` после первого токена (сложные пайплайны) — отдельный класс,
  покрываем только прямые destructive-команды;
- `git`-операции: у них свой классификатор и `approve`.

---

## 2. Контракт

### 2.1. Определения

- **Named-path** — путь, упомянутый пользователем в текущем сообщении: file-like
  токен (`backend/app/x.txt`) или строка в кавычках/бэктиках с `/` или `\`.
  URL вырезаются, мусор (`node.js`, `process.env`) отфильтровывается тем же
  `extractFileLikeTokens`, что у deliverable-gate.
- **Touched** — путь, который агент успешно создал/изменил в текущем ходе
  (`write_file`, `append_file`, `edit_file`, `patch_file`, `create_dir`,
  `move_file`). `read_file`/`grep`/`glob` его не добавляют.
- **Approved** — одноразовое разрешение `approve(path=…)`; проверяется через
  `ApprovalStore.consume(resolvedPath, callId)`. Одно разрешение = один путь.
- **Allowlisted** — точный путь из `ctx.writePathAllowlist` (онбординг).

Scope сбрасывается в начале каждого хода (`beginDestructiveScope(input)`);
`question`-ответы добавляют пути в scope **внутри** хода, но только если в ответе
есть явный путь.

### 2.2. Инварианты

- **INV-D1. Вне scope — не исполняется.** Для `delete_file`/`move_file` каждый
  path-аргумент (`path`, `from`, `to`) обязан пройти `isDestructivePathAllowed`;
  иначе `ToolResult { success:false, blocked:true }`, хендлер не вызывается.
- **INV-D2. Scope — только четыре источника.** Named-path текущего хода,
  explicit-path из ответа `question`, `approve`, touched. Плюс
  `writePathAllowlist` (явный allowlist сильнее). Никаких «все файлы в backend/».
- **INV-D3. Ответ на `question` не расширяет scope сам по себе.** «Убрать другой
  мусор» без пути ничего не добавляет; «удали `backend/foo.log`» добавляет только
  `backend/foo.log`.
- **INV-D4. Move требует обе стороны.** `from` и `to` проверяются независимо;
  named-path только для `from` не разрешает переименовать в произвольный `to`.
- **INV-D5. Bash не обходит гейт.** Команда, первый токен сегмента которой —
  `rm/rmdir/del/erase/unlink/mv` или PowerShell `Remove-Item/Move-Item/Rename-Item`,
  блокируется в `detectDangerousShape` с подсказкой использовать файловый тул.
- **INV-D6. Наблюдаемость.** Блок пишется в audit-log (`logSecurityBlock`,
  action `file_delete`/`file_write`, reason `destructive_scope`); model-facing
  текст — через `t("tool.destructive_scope_blocked")`.

### 2.3. Алгоритм

1. Начало хода: `executeAgentLoop` вызывает `beginDestructiveScope(ctx.deps.toolCtx, input)`.
   Сброс `named`/`touched`, заполнение `named` из `input`.
2. `question` после получения ответов вызывает `addDestructivePaths(ctx, answers)`.
3. `ToolExecutor.execute`: `earlyRejection → managedPolicy → enforcePathArgs →`
   **`checkDestructiveScope`** `→ url → handler`.
4. `checkDestructiveScope`:
   - не destructive-тул или нет `ctx.destructiveScope` → `null` (legacy/тесты);
   - для каждого path-аргумента: `safeResolvePath` → нормализация (lowercase на win);
   - allowed, если exact/prefix совпал с `named`, `touched`, `writePathAllowlist`,
     либо `ctx.approvals.consume(abs, call.id)` вернул grant;
   - иначе блок с текстом: путь не назван в текущем запросе; попроси пользователя
     назвать путь или вызови `approve`.
5. После успешного файлового мутирующего тула `markDestructiveTouched` добавляет
   его path-аргументы в `touched` (для следующих шагов этого же хода).
6. Новый ход сбрасывает scope: вчерашние touched не дают права удалять сегодня.

### 2.4. Bash-правило

`detectDangerousShape` режет команду по `&&`, `||`, `;`, `|`, переводам строк;
берёт первый токен каждого сегмента (пропуская env-присваивания) и блокирует
`rm/rmdir/del/erase/unlink/mv` + PowerShell-аналоги. `docker rm`, `git rm` и
`echo rm` не блокируются — первый токен другой.

---

## 3. Почему не альтернативы

| Вариант | Почему нет |
|---|---|
| Запретить `delete_file` совсем | Легитимная очистка созданных агентом temp-файлов нужна; named/touched/approve это покрывают. |
| Named-path для всех write/edit | «Почини auth» не называет файлы; обычные правки встанут. |
| Только `approve` на каждое удаление | Лишний интерактив на каждый файл; named-path уже даёт явное согласие пользователя. |
| Только bash-правило | Основной путь — `delete_file`, его и надо закрывать. |

---

## 4. Тесты

`tests/tools/destructive-scope.test.ts`:

| Случай | Ожидание |
|---|---|
| user: «удали `backend/foo.log`», delete_file(`backend/foo.log`) | allowed |
| user: «удали `backend/foo.log`», delete_file(`backend/bar.log`) | blocked, handler не вызван |
| user: «удали `backend/foo.log`», move_file(foo→other) | `to` blocked |
| ответ question «удали `backend/foo.log`» | путь добавлен, delete allowed |
| ответ question «Убрать другой мусор» | scope не изменился, delete blocked |
| `write_file` создал `tmp/x`, затем delete_file(`tmp/x`) | allowed (touched) |
| `read_file` прочитал `tmp/x`, затем delete_file(`tmp/x`) | blocked |
| `approve(path=…)` + delete_file | allowed, grant consumed |
| `writePathAllowlist` содержит путь | allowed |
| `delete_file` вне scope | `blocked:true`, handler не вызван |

Плюс `tests/security/command-blacklist.test.ts`: `rm file`, `mv a b`,
`Remove-Item x` блокируются; `docker rm x`, `git rm x`, `echo rm` — нет.

---

## 5. Риски

- **Ложные срабатывания named-path**: путь без расширения и без кавычек
  (`удали backend/tmp`) не попадёт в file-like токены. Смягчение: кавычки/бэктики
  и слэш-токены добавляются отдельно; модель может уточнить у пользователя.
- **Touched per-turn**: файл, изменённый в прошлом ходе, нельзя удалить без
  имени/approve. Это осознанно: «раньше трогал» ≠ «сейчас просили».
- **Subagents**: `destructiveScope` живёт в общем `ToolContext`; при
  `recursionDepth > 0` `beginDestructiveScope`/`addDestructivePathsFromText` не
  меняют scope — сабагент наследует named/touched родителя и не может расширить
  его своим input. Консервативно: сабагенту может не хватить scope для
  собственной очистки — тогда он просит пользователя/approve.
- **Bash-первый токен**: `sudo rm`, `env rm`, `cmd /c del` не ловятся; это
  явно уже не «прямая» команда. Долг не заводим: команда с обёрткой — тот же
  класс, что и произвольный код, и её видно в audit/approve.

---

## 6. Rollout

Без нового ключа конфига: правило always-on, как protected-path. Откат — revert
ветки; данные (session.jsonl) формат не меняют.
