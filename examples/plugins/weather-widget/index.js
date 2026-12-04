// Demo weather widget: shows what a plugin can paint in `mma web` without
// shipping HTML/JS — icons, metric cards, a progress bar and animated entry.
//
// Install: copy this folder to `~/.mma/plugins/` (or `<project>/.mma/plugins/`)
// and open `mma web`. A widget appears in a new session; "Обновить" cycles the
// forecast, "Скрыть" removes the block through `onWebAction`.
"use strict";

const VARIANTS = [
  {
    city: "Москва",
    headline: "ясно, без осадков",
    temp: "+18°",
    feels: "+17°",
    wind: "3 м/с",
    humidity: 42,
    days: [
      { icon: "sun", title: "Ср", value: "+19°", detail: "ясно" },
      { icon: "cloud-sun", title: "Чт", value: "+17°", detail: "облачно" },
      { icon: "cloud-rain", title: "Пт", value: "+14°", detail: "дождь" },
      { icon: "snowflake", title: "Сб", value: "+2°", detail: "снег" },
    ],
  },
  {
    city: "Москва",
    headline: "облачно, к вечеру дождь",
    temp: "+14°",
    feels: "+12°",
    wind: "6 м/с",
    humidity: 71,
    days: [
      { icon: "cloud-sun", title: "Ср", value: "+15°", detail: "облачно" },
      { icon: "cloud-rain", title: "Чт", value: "+12°", detail: "дождь" },
      { icon: "cloud-rain", title: "Пт", value: "+11°", detail: "ливень" },
      { icon: "wind", title: "Сб", value: "+13°", detail: "ветер" },
    ],
  },
  {
    city: "Москва",
    headline: "морозно, возможен снег",
    temp: "-4°",
    feels: "-8°",
    wind: "5 м/с",
    humidity: 86,
    days: [
      { icon: "snowflake", title: "Ср", value: "-3°", detail: "снег" },
      { icon: "snowflake", title: "Чт", value: "-6°", detail: "снег" },
      { icon: "cloud-sun", title: "Пт", value: "-2°", detail: "прояснение" },
      { icon: "sun", title: "Сб", value: "0°", detail: "ясно" },
    ],
  },
];

function widgetNode(v) {
  return {
    kind: "list",
    items: [
      {
        kind: "callout",
        tone: "info",
        title: "Погода · " + v.city,
        text: v.headline + " · обновлено только что",
      },
      {
        kind: "cards",
        columns: 4,
        cards: [
          { icon: "sun", title: "Сейчас", value: v.temp, detail: "ощущается " + v.feels },
          { icon: "wind", title: "Ветер", value: v.wind, detail: "порывы до 9 м/с" },
          { icon: "droplets", title: "Влажность", value: v.humidity + "%", detail: "точка росы 9°" },
          { icon: "thermometer", title: "Давление", value: "748", detail: "мм рт. ст." },
        ],
      },
      { kind: "cards", columns: 4, cards: v.days },
      { kind: "progress", value: v.humidity, max: 100, label: "Влажность " + v.humidity + "%" },
      {
        kind: "actions",
        actions: [
          { id: "refresh", label: "Обновить", style: "primary" },
          { id: "hide", label: "Скрыть", style: "danger", confirm: "Убрать виджет погоды из ленты?" },
        ],
      },
    ],
  };
}

const plugin = {
  name: "weather-widget-demo",
  version: "0.1.0",
  description: "Демо-виджет погоды: карточки с иконками, прогресс и анимация в чате mma web",
  minMmaVersion: "0.26.0",
  permissions: [],

  variant: 0,
  blockId: null,

  onSessionStart(ctx) {
    const webUi = ctx.webUi;
    if (!webUi || !webUi.available()) return;
    this.variant = 0;
    this.blockId = webUi.emit(widgetNode(VARIANTS[this.variant]));
  },

  onWebAction(ctx, req) {
    const webUi = ctx.webUi;
    if (!webUi) return;
    if (req.actionId === "hide") {
      webUi.remove(req.blockId);
      if (req.blockId === this.blockId) this.blockId = null;
      return;
    }
    if (req.actionId === "refresh") {
      this.variant = (this.variant + 1) % VARIANTS.length;
      webUi.update(req.blockId, widgetNode(VARIANTS[this.variant]));
    }
  },
};

// Loader reads `mod.default || mod.plugin` (same shape as `export default`).
module.exports = { default: plugin };
