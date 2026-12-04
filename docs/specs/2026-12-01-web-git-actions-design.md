# Вкладка Changes: stage / unstage / commit / discard через approval в вебе

_Дата: 2026-12-01. Ветка: `feat/web-git-actions`. Статус: реализовано._
_Оплата долга `git-actions-ui-v2` (спека git-workflow §1/§11)._

## 1. Что меняется

Вкладка Changes умела только читать (`GET /api/git*`, спека git-workflow §6).
Теперь из неё доступны четыре операции над рабочим деревом:

| Действие  | git argv                                                                  |
| --------- | ------------------------------------------------------------------------- |
| `stage`   | `git add -- <paths…>`                                                     |
| `unstage` | `git restore --staged -- <paths…>`                                        |
| `discard` | `git restore --source=HEAD --staged --worktree -- <paths…>`               |
| `commit`  | `git commit -m <message>`                                                 |

Все четыре идут **через approval-поток веба**, а не через произвольный shell:
шестого пути исполнения git нет — argv собирается на сервере из проверенных
путей, `runGit` (`src/tools/git-core.ts`) остаётся единственным исполнителем.

## 2. Почему approval нужен и как он устроен

Решение v1 (git-workflow §1): пишущие git-действия требуют подтверждения.
В вебе нет терминального `approve`-диалога; его аналог — **двухшаговый
серверный протокол** с одноразовым approval-токеном (та же идея, что
`ApprovalStore` защищённых путей: состояние, а не текст ответа).

1. `POST /api/git/approve` — **ничего не меняет**. Сервер валидирует запрос по
   актуальному `git status`, кладёт одноразовое разрешение в память процесса и
   возвращает `approvalId` + `summary` для диалога подтверждения.
2. `POST /api/git/action` — потребляет разрешение (single-use) и исполняет
   ровно то, что было одобрено.

Свойства разрешения:

- привязано к каноническому отпечатку запроса (`action` + отсортированные
  `paths` + `message`): другой набор файлов или другой commit-message — отказ;
  у `commit` дополнительно фиксируется отпечаток индекса (`stagedSignature`):
  если между approve и action в индекс попал другой файл — `409 stale_changes`;
- TTL 5 минут, живёт до первого использования; повторный `action` с тем же
  `approvalId` — `403 approval_required`;
- не более 32 висящих разрешений (старые вытесняются), просроченные чистятся;
- разрешение не переживает рестарт процесса (хранится в `WebUiState`).

Диалог подтверждения в UI показывается **до** `approve` для `commit`/`discard`
(необратимые/шумные действия); `stage`/`unstage` обратимые и идут сразу, но
всё равно проходят обе ступени. Закрытый диалог = запрос не отправлен.

## 3. Контракт REST

Auth, same-origin и токен — общие для всех `/api/*` (`server.ts`): новых
CSRF-исключений нет.

### 3.1 `POST /api/git/approve`

Тело:

```json
{ "action": "stage|unstage|commit|discard", "paths": ["src/a.ts"], "message": "fix: …" }
```

- `action` — обязательный enum.
- `paths` — 1…500 workspace-relative путей **ровно в том виде, в каком их отдал
  `/api/git/changes`**; для `commit` — `[]`/отсутствует.
- `message` — только для `commit`; `trim()` непустой, ≤ 2000 символов, без NUL.

Валидация (порядок важен — сначала дешёвые проверки, потом git):

| Условие                                                        | Статус | `error`                |
| -------------------------------------------------------------- | ------ | ---------------------- |
| не JSON / нет тела                                             | 400    | `invalid body`         |
| неизвестный `action`                                            | 400    | `bad_action`           |
| `stage`/`unstage`/`discard` без путей                          | 400    | `paths_required`       |
| путь с NUL/абсолютный/`..`/не из status                        | 400    | `path_not_in_changes`  |
| путь защищён (`.env*`, `*.key|pem|p12|crt`, скрыт политикой)   | 403    | `protected_path`       |
| идёт ход агента (`busy`)                                       | 409    | `busy`                 |
| workspace не git-репозиторий                                   | 409    | `not_a_repo`           |
| `commit` с пустым `message`                                    | 400    | `message_required`     |
| `commit` без staged-файлов                                     | 409    | `nothing_staged`       |
| `unstage` файла, которого нет в индексе                        | 409    | `not_staged`           |
| `discard` untracked / staged-new / без изменений в worktree    | 409    | `not_discardable`      |

Ответ `200`:

```json
{ "ok": true, "approvalId": "ga…", "action": "discard",
  "summary": { "action": "discard", "paths": ["src/a.ts"] }, "expiresAt": 1790000000000 }
```

`summary.message` присутствует только у `commit`.

### 3.2 `POST /api/git/action`

Тело: то же + `"approvalId": "ga…"`.

| Условие                                              | Статус | `error`                    |
| ---------------------------------------------------- | ------ | -------------------------- |
| нет/просроченный/чужой отпечаток approval            | 403    | `approval_required` / `approval_expired` / `approval_mismatch` |
| идёт другой git-action (`gitActionInFlight`)         | 409    | `git_action_in_progress`   |
| идёт ход агента (`busy`)                             | 409    | `busy`                     |
| состояние изменилось с момента approve (stale paths) | 409    | `path_not_in_changes` / `not_staged` / `nothing_staged` |
| у commit изменился состав индекса после approve      | 409    | `stale_changes`            |
| git отказал                                          | 500    | `git_failed` (+ `detail`)  |

Ответ `200`:

```json
{ "ok": true, "action": "commit", "paths": [], "title": "fix: …",
  "commit": { "hash": "abc1234" } }
```

`commit.hash` — короткий HEAD после коммита; у остальных действий поля нет.
`detail` в ошибках — первая строка stderr (≤ 400 символов), чтобы отказ был
действенным («user.name is not set», «hook declined»).

### 3.3 SSE

После успешного действия сервер инвалидирует `gitCache` и шлёт глобальное
событие `git`:

```json
{ "type": "git", "ts": 1790000000000, "action": "stage" }
```

Клиент по нему перечитывает список Changes (`sidebarGitChanged`) и снапшот
состояния (чипы), если хелпер доступен. Сессии/ходы событие не трогает.

### 3.4 Daemon-режим

`mma web --daemon` проксирует браузерный API в демон, у которого пишущих
git-маршрутов нет (`/v1/host/git/*` — read-only). Оба POST-маршрута в этом
режиме отвечают `501 { "ok": false, "error": "git_actions_unavailable_in_daemon" }`
— UI показывает ошибку, а не молчание. Расширение service API — вне объёма.

## 4. Безопасность

- Пути берутся **только** из серверного `git status` (membership-проверка):
  произвольный ввод, `../`, абсолютные пути и несуществующие файлы не проходят.
- Плюс общий workspace-джейл и hidden/protected-политика (как у `/api/git/diff`).
- `discard` не удаляет untracked-файлы и не трогает staged-new (`A`): только
  отслеживаемые модификации/удаления, восстанавливаемые из `HEAD`.
- Никакого shell: `runGit(cwd, argv)` с argv-массивом; `-c`/`--git-dir`/
  `--work-tree` по-прежнему блокирует `gitJailViolation`.
- Commit-message не интерполируется в команду — идёт значением `-m`.
- Busy guard: действие не стартует, пока идёт ход агента; одновременно
  исполняется не более одного git-action.

## 5. UI

Вкладка Changes (сайдбар): у каждой строки — кнопка `stage` (unstaged) или
`unstage` (staged); у отслеживаемых изменённых — `discard`. Staged-секция
получает строку commit-message + кнопку `commit`. `discard`/`commit` открывают
штатный `openConfirm`; во время запроса кнопки disabled и видна строка
«applying…»; ошибка показывается текстом (`web.git.*`, en/ru), вывод — только
`textContent` (XSS-guard). Boxed-панелей сверх существующего стиля нет,
inline-скриптов нет (CSP).

## 6. Гварды

| Файл | Что держит |
| --- | --- |
| `tests/modules/webui/git-actions-api.test.ts` | без approve — 403; approve→action исполняет; повторный approve-id — 403; busy — 409; discard только tracked; path traversal/чужой путь — 400; пустой commit-message — 400; commit без staged — 409; успешный commit; stale после approve — 409; состав индекса изменился — 409 `stale_changes`; expired/mismatch — 403 |
| `tests/webui-git-actions-dom.test.ts` | строки рисуют stage/unstage/discard, commit-бокс; клик stage проходит approve→action и перечитывает список; пустой message не уходит на сервер; discard спрашивает подтверждение |
| `tests/webui-i18n.test.ts` / i18n-паритет | все `web.git.*` ключи есть в en и ru |
| `tests/webui-csp-inline-script.test.ts` | CSP не ослаблен, инлайновых `<script>` нет |

## 7. Не-цели

- Push/pull/fetch/branch/reset из UI — отдельные операции, не «Changes».
- Commit amend, выбор автора, partial staging (hunk-level).
- Пишущие git-маршруты в service API и daemon-режиме.
