// Подпись запуска плагина не должна повторять имя плагина: реестровое имя
// `plugin__<плагин>__<тул>` раньше очеловечивалось целиком
// («Plugin weather weather forecast»).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setupHappyDom } from "./helpers/happy-dom";
import { setLocale } from "../src/i18n/index";

setupHappyDom(`<div id="msgs" class="msgs"></div>`);

const { I18N } = await import("../src/modules/webui/assets/js/i18n.js");
const { labelOf } = await import("../src/modules/webui/assets/js/format.js");
const { friendlyTool } = await import("../src/ui/renderer-args");
const en = (await import("../src/i18n/en.json")).default as Record<string, string>;
const ru = (await import("../src/i18n/ru.json")).default as Record<string, string>;

describe("plugin tool label", () => {
  beforeEach(() => {
    I18N.dicts = { en, ru };
    I18N.locale = "en";
    setLocale("en");
  });

  afterEach(() => setLocale("en"));

  it("web: does not repeat the plugin name when the tool starts with it", () => {
    expect(labelOf("plugin__weather__weather_forecast")).toBe("Plugin weather forecast");
  });

  it("web: keeps both names when the tool name is distinct", () => {
    expect(labelOf("plugin__demo__ping")).toBe("Plugin demo · ping");
  });

  it("web: leaves built-in tool labels untouched", () => {
    expect(labelOf("read_file")).toBe("Reading file");
  });

  it("web: localizes the plugin prefix", () => {
    I18N.locale = "ru";
    expect(labelOf("plugin__weather__weather_forecast")).toBe("Плагин weather forecast");
  });

  it("cli: shows one plugin name and keeps built-in labels", () => {
    expect(friendlyTool("plugin__weather__weather_forecast")).toBe("Plugin weather forecast");
    expect(friendlyTool("plugin__demo__ping")).toBe("Plugin demo · ping");
    expect(friendlyTool("read_file")).toBe("Reading file");
    setLocale("ru");
    expect(friendlyTool("plugin__weather__weather_forecast")).toBe("Плагин weather forecast");
  });
});
