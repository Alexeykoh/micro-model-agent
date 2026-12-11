// Settings information architecture: a key lives where its domain does.
// Guards the 0.26 settings cleanup against drift back into "all in one tab".
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { setupHappyDom } from "./helpers/happy-dom";

setupHappyDom("");
const { PANEL_SECTIONS, keyToPanel } = await import(
  "../src/modules/webui/assets/js/settings/controls.js"
);
const { registerModuleConfigKeysAtBoot } = await import(
  "../src/modules/build/profile-keys.ts"
);
// Boot регистрирует ключи модулей (INV-21); без него IA видит их как «мёртвые».
registerModuleConfigKeysAtBoot();
const { resolveConfigKey } = await import("../src/config/registry.ts");
const i18n = await import("../src/modules/webui/assets/js/i18n.js");
const readDict = (name: string): Record<string, string> =>
  JSON.parse(readFileSync(new URL(`../src/i18n/${name}.json`, import.meta.url), "utf8"));
const securityPanel = readFileSync(
  new URL("../src/modules/webui/assets/js/settings/panels-security.ts", import.meta.url),
  "utf8",
);
i18n.I18N.locale = "en";
i18n.I18N.dicts = { en: readDict("en"), ru: readDict("ru") };
const { t } = i18n;

const keysOf = (panel: string): string[] =>
  (PANEL_SECTIONS[panel] || []).flatMap((s: { keys: string[] }) => s.keys);

describe("settings IA", () => {
  it("keeps provider fallback in the model panel, not General", () => {
    expect(keysOf("general")).not.toContain("provider.fallback");
    expect(keysOf("model")).toContain("provider.fallback");
    expect(keyToPanel().get("provider.fallback")).toBe("model");
  });

  it("keeps memory rules in Memory, not Agent/Tools", () => {
    for (const key of [
      "memory.validator",
      "memory.validator.minChars",
      "memory.validator.minWords",
      "memory.validator.similarityThreshold",
      "memory.retentionDays",
    ]) {
      expect(keysOf("memory")).toContain(key);
      expect(keysOf("agent")).not.toContain(key);
      expect(keyToPanel().get(key)).toBe("memory");
    }
  });

  it("keeps HITL/compliance in Security, not Agent/Tools", () => {
    for (const key of [
      "hitl.killSwitch",
      "hitl.autoApproveLow",
      "compliance.enabled",
      "compliance.retentionDays",
    ]) {
      expect(keysOf("security")).toContain(key);
      expect(keysOf("agent")).not.toContain(key);
      expect(keyToPanel().get(key)).toBe("security");
    }
  });

  it("gives Agent Service API its own panel", () => {
    expect(keysOf("service")).toContain("service.port");
    expect(keysOf("service")).toContain("service.tls.key");
    expect(keysOf("network")).not.toContain("service.port");
    expect(keyToPanel().get("service.port")).toBe("service");
  });

  it("does not repeat the version in Advanced", () => {
    expect(keysOf("advanced")).not.toContain("version");
  });

  it("keeps the raw plugin skip list out of the Plugins tab", () => {
    expect(keysOf("plugins")).toContain("plugins.maxDrafts");
    expect(keysOf("plugins")).not.toContain("plugins.disabled");
    expect(keysOf("advanced")).toContain("plugins.disabled");
    expect(keyToPanel().get("plugins.disabled")).toBe("advanced");
  });

  it("localizes every new tab/section label", () => {
    for (const key of [
      "web.settings.service",
      "web.settings.sec.model.fallback",
      "web.settings.sec.memory.rules",
      "web.settings.sec.security.approvals",
      "web.settings.sec.advanced.service",
    ]) {
      expect(t(key)).not.toBe(key);
    }
  });

  it("frames the verifier (critic) card like the other master switches", () => {
    const agent = PANEL_SECTIONS.agent as Array<{ id: string; master?: boolean; keys: string[] }>;
    const critic = agent.find((s) => s.id === "agent.critic");
    // The accent frame holds only the on/off switch + its one-line explanation;
    // model/provider/limits stay in the plain "Verifier settings" card below.
    expect(critic?.master).toBe(true);
    expect(critic?.keys).toEqual(["critic.enabled"]);
    expect(agent.find((s) => s.id === "agent.critic.tuning")?.keys).toContain("critic.model");
    expect(keysOf("agent")).toContain("critic.enabled");
  });

  it("renders every Security section in at least one subtab", () => {
    const tabBlock = securityPanel.match(/const TABS[\s\S]*?\];/)?.[0] ?? "";
    const listed = new Set(
      [...tabBlock.matchAll(/"(security\.[a-zA-Z.]+)"/g)].map((m) => m[1]),
    );
    const sections = (PANEL_SECTIONS.security as Array<{ id: string }>).map(
      (s) => s.id,
    );
    const orphaned = sections.filter((id) => !listed.has(id));
    expect(orphaned).toEqual([]);
  });

  it("has a registry definition for every key in every panel", () => {
    const missing: Array<{ panel: string; key: string }> = [];
    for (const panel of Object.keys(PANEL_SECTIONS)) {
      for (const key of keysOf(panel)) {
        if (resolveConfigKey(key) === null) missing.push({ panel, key });
      }
    }
    expect(missing).toEqual([]);
  });

  it("does not advertise the non-existent sessionIsolation.isolatePlugins key", () => {
    expect(keysOf("sessions")).not.toContain("sessionIsolation.isolatePlugins");
  });
});
