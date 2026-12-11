# WebUI auth: loopback auto-auth + login form, no token in URL

> Задача: `WNS1Z9` ([Audit] WebUI auth: убрать токен из URL). Patch-level: меняет
> публичный контракт auth `mma web` (`src/modules/webui/auth.ts`, HTTP-поверхность
> `/api/auth`, CLI-вывод), но не формат конфига и не `session.jsonl`.

## Проблема

Токен доступа попадал в URL (`/?token=...`): история браузера, `Referer`, логи,
скриншоты, пересланные ссылки. Предыдущая волна (W2) добавляла 302-strip и cookie
одноразового входа, но `?token=` по-прежнему принимался на `/api/*` и `/events`, а
loopback-запуск без явного токена всё равно генерировал токен и прятал его в URL.
Гигиена секрета важнее «удобной ссылки».

## Целевой контракт

1. **Loopback-биндинг** (`127.0.0.1`, `localhost`, `::1`, `[::1]`) без явного
   `--token`/`WEBUI_TOKEN` — токен **не генерируется**, auth не требуется. Защита:
   строгий `Host` allowlist (анти-DNS-rebinding), same-origin для мутаций, отсутствие
   CORS. Пользователь открывает чистый URL.
2. **Non-loopback бинд или явный токен** — случайный токен (если не задан явно)
   генерируется и печатается в терминале **отдельной строкой**. UI отдаёт
   login-форму; `POST /api/auth` проверяет токен и ставит `HttpOnly; SameSite=Strict`
   cookie (`Secure` при TLS, `Max-Age`), затем `303 → /`.
3. **`?token=` не принимается** ни на документе, ни на `/api/*`, ни на `/events`.
   API-клиенты передают `x-mma-token`; браузер после входа — cookie.
4. **Токена нет в `Location`, ссылках и логах доступа.** URL, который печатает CLI и
   который получает браузер, — чистый.

## Маршрут `/api/auth`

Отдельный, вне общего auth-гейта:

- `POST /api/auth` (form-urlencoded, поле `token`): same-origin проверяется;
  - верный токен → `Set-Cookie` + `303 Location: /`, `Cache-Control: no-store`;
  - неверный/пустой → `401` + login-страница с сообщением об ошибке.
- любой другой метод → `405`.
- При отсутствии токена (loopback) логин не нужен: запрос к `/api/auth` отвечает
  `404` (эндпоинт не активен), обычный UI открыт.

Login-страница сервер-рендерится (`login-page.ts`), без inline-скриптов
(CSP `script-src 'self'` не ослабляется), форма `method="post" action="/api/auth"`,
парольное поле `name="token"`.

## Auth-гейт

- `checkAuth(req, s)` принимает **только** `x-mma-token` и cookie `mma_web_auth`;
  query-токен удалён. `s.token == null` → разрешено (loopback).
- Неаутентифицированный document-GET (`/`, `/index.html`, `Accept: text/html`) →
  login-страница (`200`); прочие неаутентифицированные запросы (`/api/*`, `/events`,
  статика) → `401`.
- Успешный вход cookie — единственный браузерный креденшел; `/events` (EventSource)
  работает по cookie без query.

## Генерация токена

- `isLoopbackBind(host)` — предикат loopback (включая `[::1]`).
- `needsAuthToken(host, explicit)` — `true` для non-loopback или явного токена.
- `startWebUi`/`startWebDaemon` генерируют токен только при `needsAuthToken` и
  отсутствии заданного. `startServer` по-прежнему отказывает non-loopback без токена.

## Отказ от 302-strip

Удаляются `stripTokenParam`, 302-ветка в `static-assets.ts`, клиентский
`stripTokenFromUrl` и чтение `?token=` в `assets/js/api.ts` / `assets/js/sse.ts`.
`api.ts` больше не шлёт `x-mma-token` (браузеру он не нужен — cookie).

## Тесты

- loopback без токена: `GET /` → `200` (обычный UI), `GET /api/state` → `200`.
- non-loopback/токен: `GET /` → login-страница; `/api/state` без cookie → `401`.
- `POST /api/auth` верный → `Set-Cookie` (`HttpOnly`, `SameSite=Strict`, `Max-Age`)
  + `303 Location: /`; неверный → `401`; `Secure` только на TLS.
- `?token=` отвергнут на document, `/api/*`, `/events`.
- `Location` и печатный URL не содержат токен.
- `needsAuthToken`/`isLoopbackBind` — юнит-тесты.

## Вне скоупа

TLS-терминация, reverse-proxy `x-forwarded-proto` (по-прежнему не доверяем),
много пользователей/роли, ротация токена во время работы.
