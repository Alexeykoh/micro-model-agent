# Аудит тулов W2: SSRF редиректов, MCP caps, scope grep/glob, TOCTOU download

**Задача:** `PE8KC3` · **Ветка:** `fix/audit-tools-w2` · **Уровень:** patch (без смены
публичного API; меняется поведение enforcement и декларации тулов).

## Текущее поведение

- `browser` проверяет SSRF только на стартовом URL (`src/tools/browser.ts:93`,
  `src/modules/browser/session.ts:139-152`). `page.route` нет, поэтому 302 на
  `127.0.0.1`, subresource с приватного хоста и клик по ссылке проходят.
- `grep` без `path` ищет от `baseDir` и не фильтрует выдачу по scope/denied/protected
  (`src/tools/grep-tool.ts:193,215`): субагент видит содержимое чужих файлов.
- `mcpToolSecurity` выводит `pathArgs` из схемы, но оставляет `caps: []`
  (`src/modules/mcp/tool-shape.ts:10-35`). `isWritableTool` считает такой тул
  читающим, `checkToolPath` не применяет protected-пути записи, read-only политика
  его не блокирует.
- `glob` кешируется исполнителем, но ключ мемо не содержит `ctx.scope`
  (`src/tools/executor-memo.ts:22`): выдача родителя отдаётся субагенту.
- `define_capability` пишет файл и грузит код с `caps: []`, не учитывает
  `writePathAllowlist`, не отражён в `changes/capture` (`src/tools/define-capability.ts:75,143`).
- `download_file` не делает TOCTOU-recheck перед записью, `max_bytes` берётся из
  аргумента без клампа (`src/tools/download-file.ts:72,107-109`). `download_file` и
  `restore_file` не считают `maxFileOperations`; бюджет-подсказка знает `create-dir`,
  а тул называется `create_dir` (`src/tools/file-ops-budget.ts:15-22`).
- `capture.ts` хеширует `after`/`toBefore` без проверки размера
  (`src/modules/changes/capture.ts:51-53,170,185`): гигантский файл читается в память.
- `attach_image` полагается только на проверки в хендлере, декларация — `manual`
  (`src/tools/attach-image.ts:19-111`).
- `earlyToolRejection` всегда применяет tag-фильтр, а `applyToolSelection` показывает
  включённый экспериментальный тул независимо от тегов
  (`src/tools/tool-selection.ts:44-50` vs `src/tools/executor-reject.ts:83`).
- git-мутации не попадают ни в `OP_BY_TOOL`, ни в `EXCLUDED_TOOLS`.

## Инварианты

1. **INV-10 (enforcement — одна точка).** Политика пути/URL применяется до хендлера
   по декларации `security`; хендлер не единственный барьер.
2. **SSRF покрывает весь сетевой трафик браузера**, не только `goto`.
3. **Декларация не врёт:** `pathArgs` ⇒ fs-cap, `urlArgs` ⇒ net-cap; это верно и для
   MCP/плагинных тулов.
4. **Мемо не пересекает границы скоупа.**
5. **Журнал изменений не читает файлы сверх `changes.maxFileBytes`.**

## Изменения по функциям

### 1. Браузер: перехват всех запросов

Новый `src/modules/browser/request-policy.ts`:
`isBrowserRequestAllowed(url, networkSecurity)` — `data:`/`blob:`/`about:` разрешены
(не сеть), только `http(s)`, затем `isUrlAllowedAsync` (DNS-aware SSRF).
`LaunchConfig` получает `networkSecurity`; `PlaywrightDriver.launch` ставит
`context.route("**/*")` и `abort("blockedbyclient")` для запрещённого запроса;
`goto` дополнительно сверяет финальный URL. `bridge-server.mjs` (production под Bun)
ставит такой же route с зеркальной проверкой, получая конфиг в `launch`.

### 2. grep без `path`

Новый `src/tools/grep-filter.ts`: разбирает строки `path:line:text` (учёт `C:\`),
резолвит путь и отбрасывает вне scope/denied/protected. `grep-tool` применяет фильтр
к выдаче любого движка, сохраняя строку-пометку о скрытых совпадениях.

### 3. MCP `pathArgs` и гейт

`mcpToolSecurity`: при непустых `pathArgs` добавляет `{ fs: "any" }` (консервативно:
сервер может писать). `definitionProblem` (плагины) отклоняет декларацию, где
`pathArgs` без fs-cap или `urlArgs` без net-cap. `tests/tools/security-decl.test.ts`
проверяет builtin-, MCP- и плагинную декларации.

### 4. glob-мемо и scope

`ToolMemo` получает аксессор scope и кладёт его в ключ: выдача под одним scope не
отдаётся под другим.

### 5. define_capability

`caps: [{ fs: "write" }]`; перед записью — `assertWritable` (onboarding-allowlist) и
`recheckWrite` для `.mma/plugins/drafts/<name>.ts`; тул добавлен в `EXCLUDED_TOOLS`
с причиной (черновик — не пользовательская правка, откат не нужен).

### 6. download_file и бюджет

`[SECURITY BLOCKED]` при `recheckWrite` до `mkdir/write`. `max_bytes` клампится
`MAX_DOWNLOAD_BYTES`. Лимит `maxFileOperations` и инкремент вынесены в
`ToolExecutor.execute` для fs-write тулов, которые не ведут счёт сами
(`download_file`, `restore_file`, будущие); существующие тулы остаются
self-managed. `FILE_TOOLS` исправлен на `create_dir` и включает
`patch_file/download_file/restore_file`.

### 7. capture, attach_image, experimental, git

- `shaOf` проверяет `stat.size` до чтения; в `after()` файл сверх лимита пишется с
  `after: null`, без чтения в память.
- `attach_image`: `caps` = fs:read + net, `pathArgs: ["source"]`,
  `urlArgs: ["source"]`; `enforcePathArgs` пропускает URL-значения, `enforceUrlArgs` —
  не-URL значения (`clipboard`, локальный путь). Ручные проверки в хендлере остаются
  как защита от TOCTOU.
- `earlyToolRejection`: включённый экспериментальный тул не режется tag-фильтром
  (как и в `applyToolSelection`).
- `git` → `EXCLUDED_TOOLS` («git-мутации не файловые снапшоты»).

## Тесты (каждый падал бы без правки)

- `tests/modules/browser/request-policy.test.ts` — data/blob разрешены, приватный
  HTTP/redirect-host запрещён.
- `tests/tools/grep-scope.test.ts` — grep без path не отдаёт scope/denied/protected.
- `tests/tools/security-decl.test.ts` — MCP pathArgs ⇒ fs-cap; плагин с
  несогласованной декларацией отклоняется; attach_image декларирует path/url.
- `tests/tools/memo.test.ts` — разные scope не делят мемо.
- `tests/tools/define-capability.test.ts` — fs:write, excluded, allowlist.
- `tests/tools/download-file.test.ts` — кламп `max_bytes`, recheckWrite.
- `tests/tools/file-ops-budget.test.ts` — executor блокирует/считает fs-write;
  `create_dir` в списке.
- `tests/changes/capture.test.ts` — after сверх лимита не пишет blob.
- `tests/tools/enforcement-tags.test.ts` — включённый experimental не `tags_blocked`.

## Риски

- `attach_image` с `net`-cap блокируется read-only managed-политикой — считается
  корректным (URL-источник делает сетевой запрос).
- MCP `fs:"any"` требует права записи у субагента даже для читающих серверов —
  консервативный выбор до появления явной аннотации read-only в MCP.
- Перехват `context.route` добавляет задержку на каждый запрос; проверка включается
  только при включённой сетевой политике.
