# Аудит Session/WebUI: traversal, URIError, Host allowlist, cross-project

**Статус:** patch-level, реализуется в ветке `fix/audit-session-webui` (PFT `CPVSSF`).
**Дата:** 2026-12-11.
**Область:** `src/modules/session`, `src/modules/webui`, `src/modules/service/api`,
`src/cli/web-command.ts`. `src/llm`, `src/core`, `CHANGELOG.md` не трогаются.

## 1. Поведение, которое считается правильным

1. **Id сессии — непрозрачный, но проверяемый контракт.** Допустимая форма:
   `^ses_[a-z0-9_]{1,80}$`. Любой id другой формы не адресует файловую систему.
2. **Ошибка клиента не роняет процесс.** Битый `%`-escape в URL даёт `400`,
   а не `URIError` из `decodeURIComponent`.
3. **`Host` — не доверенный источник.** Запрос с `Host`, которого нет в
   allowlist (`127.0.0.1`, `localhost`, `[::1]`, `s.host`, `WEBUI_HOST`, а также
   literals-IP), отвергается `400` до auth/same-origin. Это закрывает DNS
   rebinding: страница `evil.example` после ребиндинга на `127.0.0.1` пришлёт
   `Host: evil.example` и не попадёт в API.
4. **`mma web` по умолчанию работает с токеном.** Если `WEBUI_TOKEN`/`--token`
   не заданы, CLI генерирует случайный токен и печатает/открывает URL с
   `?token=`. Токен остаётся defense-in-depth поверх Host allowlist.
5. **Сессия чужого проекта не читается и не удаляется** через `/api/sessions`:
   перед read/delete проверяется `inWorkspace(meta, workspace)`; чужая — `404`
   (не раскрываем существование).
6. **Favicon не выходит за workspace.** Кандидат разрешается `realpathSync` и
   обязан оставаться внутри `realpath(workspace)`; symlink наружу игнорируется.
7. **Daemon-адаптер не обходит капы web-транспорта.** Тела читаются через
   `bodyCapFor` (1 МБ на обычных маршрутах, 768 МБ только `POST /api/message`),
   переполнение — `413`; `POST /api/message` валидируется `parseMessageBody`
   (кап текста, формат/число/размер картинок, `display`).

## 2. Дефекты (file:line на момент аудита) и воспроизведение

| # | Дефект | Место | Repro |
| - | ------ | ----- | ----- |
| 1 | `getSessionDir = join(baseDir, id)` без проверки | `src/modules/session/store.ts:54` | `DELETE /v1/sessions/..%2F..%2F<dir>` → удаление каталога с `meta.json` вне базы |
| 2 | `decodeURIComponent` без try/catch в диспетчере | `src/modules/webui/session/session-item.ts:22,31…`; `server.ts:182-236` | `GET /api/sessions/%E0%A4%A/history` → `URIError` → падение листенера |
| 3 | `reqUrl` из клиентского `Host`; tokenless loopback | `src/modules/webui/server.ts:190`, `auth.ts:68-77` | DNS rebinding: `Host: evil.test` + `Origin: http://evil.test` проходит `sameOrigin`, токена нет |
| 4 | read/delete без `inWorkspace` | `src/modules/webui/session/sessions-api.ts:203-245`, `session-item.ts:13-73` | `DELETE /api/sessions/<id чужого проекта>` → 200 |
| 5 | Favicon читает symlink за jail | `src/modules/webui/favicon.ts:56-75` | symlink `favicon.png -> ../../secret` отдаётся |
| 6 | Daemon читает тело с `MAX_BODY_BYTES` и ручным разбором message | `daemon-api.ts:117,121`, `daemon-api-routes.ts:43…` | 2 МБ на `POST /api/config` принимается; `images` не валидируются |

## 3. Изменения по функциям

- `src/modules/session/id.ts` — `SESSION_ID_RE`, `isValidSessionId`,
  `InvalidSessionIdError`.
- `src/modules/session/store.ts` — `getSessionDir` бросает `InvalidSessionIdError`
  для недопустимого id (единственная точка enforcement); read-методы
  (`sessionExists`, `loadMeta*`, `loadHistory`, `loadRotatedHistory`,
  `loadSessionLog*`, `loadCheckpoint`, `loadInterrupt`, `deleteSession`,
  `archiveHistory`) для недопустимого id возвращают пустое значение, а не
  трогают ФС.
- `src/runtime/decode.ts` — `safeDecode` (`null` на битом escape).
- `src/modules/webui/auth.ts` — `normalizeHostHeader`, `hostAllowed`; `Host`
  allowlist.
- `src/modules/webui/server.ts` — проверка `Host` до построения `reqUrl`;
  общий `try/catch` вокруг диспетчера (`URIError` → `400`, прочее → `500`);
  SSE-поток вынесен в `events-stream.ts` (бюджет 300 строк).
- `src/modules/webui/state.ts` — `generateWebToken()`.
- `src/cli/web-command.ts` — случайный токен по умолчанию, URL с `?token=`.
- `src/modules/webui/session/session-item.ts` — `safeDecode` (битый → `400`);
  ранний гард `resolveOwnedSession` (нет менеджера → `503`, нет меты/чужая →
  `404`).
- `src/modules/webui/session/sessions-api.ts` — `inWorkspace` в
  `handleSessionDelete`.
- `src/modules/webui/favicon.ts` — `realpathSync` + containment-проверка.
- `src/modules/webui/daemon-body.ts` — `readDaemonJson` через
  `util.readBody` (кап маршрута).
- `src/modules/webui/daemon-api.ts` / `daemon-api-routes.ts` — использовать
  `readDaemonJson`; `BodyTooLargeError` → `413`; `POST /api/message` →
  `parseMessageBody`.
- `src/modules/service/api/sessions-api.ts`, `host-sessions.ts` — `safeDecode`
  + `isValidSessionId` → problem `400` (`validation`).

Граница webui намеренно отдаёт `404` для id неканонической формы (а не `400`):
store уже не даёт обратиться к ФС, а легаси-сессии старого формата и тестовые
фикстуры не должны ломаться. Каноничный `400` — на service API, где контракт
id формальный.

## 4. Тесты

- `tests/session/store-id-validation.test.ts` — store: traversal/абсолютный
  путь не удаляет и не читает; чтение невалидного id безопасно.
- `tests/webui-session-traversal.test.ts` — webui: `..%2F` → `404`, битый
  escape → `400` (процесс жив).
- `tests/webui-host-allowlist.test.ts` — `Host: evil.test` → `400`,
  loopback → `200`.
- `tests/webui-token-default.test.ts` — `runWeb`-seam: `generateWebToken` и
  `urlWithToken` (без подъёма процесса).
- `tests/webui-session-project-scope.test.ts` (расширение) — read/delete
  чужой сессии → `404`.
- `tests/webui-favicon.test.ts` (расширение) — symlink/junction наружу →
  маскот, не файл.
- `tests/webui-daemon-caps.test.ts` — daemon: тело > маршрутного капа → `413`,
  невалидные картинки/`display` → `400`, текст капается.
- `tests/service/sessions-traversal.test.ts` — `/v1/sessions/..%2F..` → `400`.

## 5. Риски

- **Смена дефолта токена** ломает сценарии, где `mma web` открывали по «голому»
  loopback-URL без токена. Это осознанно; CLI печатает URL с токеном.
- **Allowlist `Host`** может отклонить доступ по доменному имени, если оно не
  задано `WEBUI_HOST`; literals-IP разрешены, чтобы LAN/Docker не отвалились.
- **Ужесточение store** может спрятать каталоги с неканоническими именами из
  списка (они и раньше не были валидными сессиями).
- Совместимость: `session.jsonl`, формат конфига и публичный API модулей не
  меняются; меняется только реакция на невалидный ввод.
