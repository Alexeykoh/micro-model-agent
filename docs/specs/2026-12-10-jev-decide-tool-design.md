# `jev_decide` — нативный тул решений (экспериментальный)

**Статус:** активная. **Задача:** `HP2H89` (`feat/jev-decide-tool`).

## 1. Контекст

Слой решений (`decision.*`, спека `2026-12-10-decision-layer-design.md`) умел
только пробу из настроек. Демонстрация «агент использует Jev» шла через
shell-скрипт: полный JSON обрезался лимитом tool-output, агент писал его в
`%TEMP%` и читал обратно. Нужен нативный тул с компактным ответом.

## 2. Контракт тула

`jev_decide` (System One: `choice` / `noul` / `score`):

- вход: `state` (≤8000 символов) + `questions` — карта `id → вопрос`, до 8
  вопросов; `choice.criteria` — `{label: description}`, `score.criteria` —
  упорядоченный массив уровней, `noul` — без `criteria`;
- выход: **компактный typed-текст**, не JSON: `department: returns (confidence
  0.99)`, `urgency: 0.74`, `frustration: 1.02 — Frustrated (confidence 0.97)`;
  заголовок `system one · <model> · <ms>`; `boundedOutput: true`, потолок 2000
  символов;
- ошибки: `decision_disabled` (слой выключен, подсказка «Settings → Agent →
  Decisions»), `decision_request` (не-2xx/таймаут; `retryable: false`, hint
  проверить endpoint/model/ключ), `invalid` для формы вопросов (без сети);
- `security: { caps: [{ net: true }] }`: адресат — endpoint из конфига, не из
  аргументов; SSRF-политика уже применена пробой/клиентом.

## 3. Условная видимость

`ToolDefinition.when?: (ctx: ToolContext) => boolean` — аддитивный шов
контракта тулов:

- `ToolExecutor.selectForLLM` отбрасывает тулы с `when(ctx) === false` **до**
  tag-фильтра, поэтому `alwaysOn` не делает выключенный тул видимым;
- `earlyToolRejection` отказывает прямому вызову такого тула
  (`tool.disabled_blocked`), даже если модель угадала имя;
- `jev_decide` объявлен `alwaysOn: true` + `when: (ctx) =>
  ctx.config.decision?.enabled === true`: при включённом слое он входит в
  default-набор без `enable_tools`, при выключенном — отсутствует в схеме.

Жёсткий `toolAllowlist` остаётся границей: `when` применяется поверх него.

## 4. Экспериментальность

- описание тула начинается с `[experimental]`;
- секция настроек: «Решения (экспериментально)» / «Decisions (experimental)»;
- совместимость формы и доступность могут меняться — это записано в описании,
  которое видит модель.

## 5. Визуальный маркер

- `mma web`: строка действия получает класс `.act.jev`, бейдж `JEV` и акцент
  `--accent`; маркер добавлен и в живой ход, и в replay истории, и в карточку
  субагента;
- CLI: категория `decision` в `src/ui/theme.ts` (акцент cyan) + friendly-метка
  `tool.friendly.jev_decide` = «Решение Jev (эксперим.)»;
- имя тула пользователю не показывается (STYLE.md), только локализованная метка.

## 6. Не входит

- использование решений в критике/аудите/маршрутизации внутри петли;
- калибровка порогов `minConfidence` и эвалы качества;
- отдельный экран истории решений (сейчас — строка в ленте).

## 7. Проверки

- `tests/tools/jev-decide.test.ts` — disabled без сети, компактный вывод,
  валидация вопросов, HTTP-ошибка;
- `tests/tools/jev-visibility.test.ts` — в схеме только при enabled, прямой
  вызов при disabled отклоняется;
- `tests/tools/security-decl.test.ts` — декларация `security` (автоматически);
- `tests/i18n.test.ts`, `tests/webui-i18n.test.ts` — ключи;
- живой прогон в `mma web`: тул в схеме, бейдж `JEV`, компактный ответ.
