# Вкладки групп ключей в настройках плагинов

**Дата:** 2026-12-06 · **Ветка:** `feat/plugin-settings-tabs` · **Статус:** контракт до кода

## 1. Контекст и цель

Подстраница настроек плагина (`Plugins · MCP` → шестерёнка) сейчас рисует все ключи
`settingsSchema` одним плоским списком. У плагина с 22 ключами (Google / Apple / права /
лимиты) пользователь не видит структуры и не может быстро найти нужное.

Цель — дать плагину объявить **название вкладки** для каждого ключа и рисовать эти группы
в подстранице как настоящие вкладки. Это аддитивное изменение публичного контракта
плагина (`settingsSchema`), поэтому без `group` всё работает как раньше.

## 2. Публичный контракт

В `PluginSettingDef` (`src/modules/types.ts`) добавляется опциональное поле:

```ts
export interface PluginSettingDef {
  key: string;
  type: "string" | "number" | "boolean" | "enum" | "list" | "json";
  title?: string;
  description?: string;
  /** Название вкладки в подстранице настроек. */
  group?: string;
  default?: unknown;
  enum?: string[];
  min?: number;
  max?: number;
  secret?: boolean;
  placeholder?: string;
}
```

`group` — **строка плагина**, а не i18n-ключ: перевод не подставляется. Плагин сам
решает язык и текст (например `"Google"`, `"Права"`, `"Limits"`). Значение не влияет
на ключ в `settings.json`, на REST `PUT` и на хуки — это только подсказка для рендера.
Единственный новый i18n-ключ — `web.settings.plugin_settings_general` для вкладки
ключей без `group`.

Пример:

```ts
settingsSchema: [
  { key: "clientId", type: "string", group: "Google" },
  { key: "teamId", type: "string", group: "Google" },
  { key: "appId", type: "string", group: "Apple" },
  { key: "notify", type: "boolean", title: "Уведомления", group: "Права" },
  { key: "retries", type: "number", group: "Лимиты" },
]
```

## 3. Валидация схемы

`validateSettingsSchema` (`src/modules/plugins/settings-schema.ts`) сохраняет поведение
для всех существующих полей: невалидный **деф** по-прежнему отбрасывается с warning,
регистрация плагина не страдает. Для `group` действуют мягкие правила:

| Значение | Результат |
|---|---|
| Отсутствует | Деф без поля `group`, warning нет (старый контракт) |
| Строка, непустая после `trim()` | Сохраняется в усечённом виде, warning нет |
| Пустая строка / только пробелы | Поле `group` удаляется, секция неявная, warning нет |
| Не строка (`number`, `object`, …) | Поле `group` удаляется, **деф остаётся**, warning |
| Строка длиннее 64 символов после `trim()` | Поле `group` удаляется, **деф остаётся**, warning |

То есть плохая подсказка для UI не лишает пользователя настройки: теряется только
сама группировка. Warning содержит ключ настройки и слово `group`. Предел 64 символа
совпадает с пределом длины ключа и защищает вёрстку от случайно длинной строки.

Санитизированные дефы (с усечённым `group`) идут дальше в `PluginSettingsStore.getView()`
и через `GET /api/plugins/:name/settings` в фронтенд без дополнительных преобразований.

## 4. Рендер в вебе

`pluginSettingsForm` (`src/modules/webui/assets/js/settings/plugin-settings-form.ts`):

1. Дефы разбиваются на секции **в порядке первого появления** `group`. Повтор того же
   заголовка присоединяет ключ к уже существующей секции, новую секцию не создаёт.
2. Если хотя бы у одного дефа есть непустой `group`, рисуется `div.pform-tabs`
   (`role="tablist"`) с одной `button.pform-tab` (`role="tab"`, `aria-selected`,
   `data-group`) на секцию и по `div.pform-panel` (`role="tabpanel"`, `data-group`)
   со строками этой секции. Видна только первая панель; клик по вкладке ставит класс
   `active`, обновляет `aria-selected` и снимает `hidden` с нужной панели.
3. Заголовок вкладки — строка плагина из `group`, записанная через `textContent` (`el`),
   то есть разметка из схемы не исполняется. Для неявной секции (ключи без `group`
   и с пустым после `trim`) используется `t("web.settings.plugin_settings_general")`
   («General» / «Общее»).
4. Порядок строк внутри панели — порядок ключей в схеме. Контролы, секреты и `PUT`
   по одному ключу не меняются.

CSS для `.pform-tabs`, `.pform-tab`, `.pform-tab.active` и `.pform-panel` живёт рядом
с `.pform` в `src/modules/webui/assets/styles.css`: настоящие вкладки с нижней границей
и акцентом у активной, без новых зависимостей и без инлайн-скриптов. Скрытые панели
пользуются общим правилом `[hidden] { display: none !important; }`.

## 5. Обратная совместимость

- Плагины без `group` рендерятся **точно как раньше**: ни одного `.pform-tabs` и ни
  одной `.pform-panel`, тот же порядок `.row` прямо в `.pform`, те же контролы.
- `settings.json`, `ctx.settings.get(name)`, `PUT /api/plugins/:name/settings` и формат
  `session.jsonl` не меняются: `group` не сохраняется и не передаётся в значениях.
- Плагин с невалидным `group` теряет только вкладку; ключ остаётся редактируемым.
- Заголовки вкладок приходят из схемы плагина; единственный новый i18n-ключ —
  `web.settings.plugin_settings_general` для негруппированных ключей.

## 6. Тесты и гейты

| Файл | Что проверяет |
|---|---|
| `tests/plugin-settings-schema.test.ts` | `group` сохраняется усечённым; невалидный `group` удаляется с warning, деф жив; деф без `group` не меняется |
| `tests/webui-plugin-settings-form.test.ts` | старые дефы без вкладок; вкладки и панели по первому появлению; General для негруппированных; переключение панелей и `aria-selected` |
| `tests/webui-plugin-settings-api.test.ts` | REST по-прежнему отдаёт схему и значения |
| `tests/i18n.test.ts`, `tests/docs-link-check.test.ts`, `tests/docs-consistency.test.ts`, `tests/changelog-health.test.ts` | новый ключ есть в en/ru, ссылки, описания и changelog не разошлись |

Целевой прогон: `bun test tests/webui-plugin-settings-form.test.ts
tests/plugin-settings-schema.test.ts tests/webui-plugin-settings-api.test.ts
tests/i18n.test.ts tests/docs-link-check.test.ts tests/docs-consistency.test.ts
tests/changelog-health.test.ts` и `bun run quality`. Полный `bun test` — только на деплое/релизе.

## 7. Что не делается

- Локализация заголовков вкладок движком (кроме General) и новые i18n-ключи.
- Изменение формата файла настроек, REST-контракта или прав плагинов.
- Сортировка секций по алфавиту и вложенные группы: только плоский список в порядке
  схемы.
- Правка `sidebar/plugins.ts`, `settings/panels-plugins.ts` и поддиалога — отдельная
  работа другого агента.
