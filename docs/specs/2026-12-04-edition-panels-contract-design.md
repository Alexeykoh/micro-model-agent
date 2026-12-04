# Edition-панели настроек: контракт `GET /api/config` и фильтрация UI

**Дата:** 2026-12-04 · **Статус:** реализовано · **Задача:** PF38UL
**Опора:** [build composition](./2026-11-26-build-composition-design.md) (BC2),
[gates](../agents/gates.md), [style](../design/ui/STYLE.md).

## 1. Проблема

`src/modules/webui/assets/js/settings/controls.ts` экспортировал `filterPanelSections`,
но в `src/` не было ни одного вызывающего. Edition (BC2) резолвил модули, тулы,
команды и поверхности, но все потребители `PANEL_SECTIONS` рисовали полный набор
панелей — allowlist edition не действовал.

## 2. Контракт

`GET /api/config` получает аддитивное опциональное поле `editionPanels?: string[]`:

- без активного манифеста сборки поле **отсутствует** — дефолтный ответ байт-в-байт
  прежний, все панели видимы;
- с манифестом поле содержит id панелей из `getActiveEditionSets()?.panels`;
- `[]` и неизвестные id означают fail closed — ни одной панели.

Источник правды — `src/modules/webui/settings/config-contracts.ts` (`ConfigGetResponse`).
Тип на клиенте — `settings.editionPanels` (`core/store/settings.ts`). Нового REST-маршрута
и SSE-события нет.

## 3. Поведение клиента

- `setEditionPanels` приводит некорректное значение к `[]` и не выбрасывает.
- `filterPanelSections` возвращает `{}` для пустого/неизвестного allowlist.
- `applyPanelVisibility` скрывает все `#setMenu .mi[data-p]` и `.content-col .panel`
  вне allowlist; `renderPanel` для скрытой панели возвращается сразу;
  `selectSettingsPanel` отказывается её открыть.
- Поиск по настройкам индексирует только видимые панели через
  `keyToPanel(visiblePanelSections())`.
- Все потребители `PANEL_SECTIONS` (settings/panels, panels-security, panels-agent,
  model-panel, panels-memory, panels-plugins, search, modal, write) идут через фильтр.

## 4. Инварианты и гейты

| Инвариант | Гейт |
| --- | --- |
| Без манифеста ответ/DOM не меняются | `tests/webui-edition-panels-transport.test.ts`, `tests/webui-settings.test.ts` |
| Пустой/битый allowlist fail closed | `tests/webui-edition-panels.test.ts` |
| Все файлы ≤300 строк, allowlist пуст | `tests/arch/file-size.test.ts` |
| Типы клиента и сервера сходятся | `bun run typecheck`, `bun run typecheck:frontend` |

## 5. Не-цели

- Редактирование edition и применение патчей из UI (это `mma build apply`).
- Новый публичный REST-контракт или версионирование `/api/config`.
- Изменение набора тулов/модулей — они уже управляются BC2.
