import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULTS } from "../../src/config/defaults";
import {
  computeConfigRevision,
  resolveConfigProfile,
  sortProfileLayers,
} from "../../src/config/profile-resolve";
import type { ConfigProfileLayer } from "../../src/config/profile-types";
import { redactConfigSecrets } from "../../src/config/redact";

/**
 * Гейт W-BC1 (H02 §7, build composition §9 gates 3–5): снимок → патч →
 * эффекты, managed fail closed, детерминированная revision, отсутствие
 * прямого изменения чужого домена (INV-19) и секретов в дампе.
 */

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

function layer(partial: Partial<ConfigProfileLayer> & Pick<ConfigProfileLayer, "id" | "values">): ConfigProfileLayer {
  return {
    source: "project://.mmrc",
    origin: "project",
    order: 0,
    ...partial,
  };
}

function base() {
  const config = structuredClone(DEFAULTS);
  config.security.network.allowLoopback = false;
  config.security.sessionEncryption.enabled = false;
  return config;
}

describe("config profile W-BC1: resolution, attribution and effects", () => {
  it("applies layers to a cloned base and attributes the winning owner", () => {
    const input = base();
    const result = resolveConfigProfile({
      base: input,
      layers: [
        layer({
          id: "home-patch",
          source: "home://config-profile.json",
          origin: "home",
          order: 10,
          values: { "security.network.allowLoopback": true, contextWindow: 65536 },
        }),
        layer({
          id: "project-patch",
          source: "project://.mmrc",
          origin: "project",
          order: 0,
          values: { "security.network.allowLoopback": false, locale: "ru" },
        }),
      ],
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const { config, attribution, revision, effects } = result.resolution;
    // Проект перекрывает home по поисхождению.
    expect(config.security.network.allowLoopback).toBe(false);
    expect(config.contextWindow).toBe(65536);
    expect(config.locale).toBe("ru");
    expect(attribution["security.network.allowLoopback"].layerId).toBe("project-patch");
    expect(attribution.contextWindow.layerId).toBe("home-patch");
    expect(revision).toMatch(/^sha256:[0-9a-f]{64}$/);
    // Эффекты объединены и не дублируются (REBUILD + i18n).
    expect(effects).toContain("provider.rebuild");
    expect(effects).toContain("context.resize");
    expect(effects).toContain("i18n.reload");
    expect(new Set(effects).size).toBe(effects.length);
    // База не мутирована: резолв работает на копии.
    expect(input.security.network.allowLoopback).toBe(false);
    expect(input.contextWindow).not.toBe(65536);
  });

  it("sorts layers by (originRank, order, id)", () => {
    const sorted = sortProfileLayers([
      layer({ id: "managed", origin: "managed", source: "managed://p", order: 1, values: {} }),
      layer({ id: "cli", origin: "cli", source: "cli://p", order: -1, values: {} }),
      layer({ id: "home", origin: "home", source: "home://p", order: 100, values: {} }),
      layer({ id: "project", origin: "project", source: "project://p", order: 5, values: {} }),
      layer({ id: "local", origin: "local-distribution", source: "local://p", order: 999, values: {} }),
    ]);
    expect(sorted.map((item) => item.id)).toEqual([
      "local",
      "home",
      "project",
      "cli",
      "managed",
    ]);
  });

  it("is deterministic for the same base and layers", () => {
    const layers = [layer({ id: "a", values: { "security.network.allowLoopback": true } })];
    const first = resolveConfigProfile({ base: base(), layers });
    const second = resolveConfigProfile({ base: base(), layers });
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    expect(first.resolution.revision).toBe(second.resolution.revision);
  });
});

describe("config profile W-BC1: fail closed", () => {
  it("rejects unknown keys, aliases, duplicate ids, bad types and equal-order conflicts", () => {
    const unknown = resolveConfigProfile({
      base: base(),
      layers: [layer({ id: "x", values: { "no.such.key": true } })],
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) expect(unknown.issues[0]?.code).toBe("unknown-key");

    const alias = resolveConfigProfile({
      base: base(),
      layers: [layer({ id: "x", values: { "context.window": 4096 } })],
    });
    expect(alias.ok).toBe(false);
    if (!alias.ok) expect(alias.issues[0]?.code).toBe("alias-key");

    const badType = resolveConfigProfile({
      base: base(),
      layers: [layer({ id: "x", values: { "security.network.allowLoopback": "yes" } })],
    });
    expect(badType.ok).toBe(false);
    if (!badType.ok) expect(badType.issues[0]?.code).toBe("invalid-value");

    const duplicate = resolveConfigProfile({
      base: base(),
      layers: [
        layer({ id: "same", order: 1, values: { locale: "ru" } }),
        layer({ id: "same", order: 2, values: { locale: "en" } }),
      ],
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.issues.map((i) => i.code)).toContain("duplicate-id");

    const equalOrder = resolveConfigProfile({
      base: base(),
      layers: [
        layer({ id: "a", order: 5, values: { locale: "ru" } }),
        layer({ id: "b", order: 5, values: { locale: "en" } }),
      ],
    });
    expect(equalOrder.ok).toBe(false);
    if (!equalOrder.ok) expect(equalOrder.issues.map((i) => i.code)).toContain("key-conflict");
  });

  it("fails closed when a local layer weakens a managed key (INV-BC-7)", () => {
    const result = resolveConfigProfile({
      base: base(),
      layers: [
        layer({
          id: "corp-baseline",
          source: "managed://policy/corp-baseline",
          origin: "managed",
          order: 100,
          values: { "security.sessionEncryption.enabled": true },
        }),
        layer({
          id: "local-override",
          source: "cli://--patch",
          origin: "cli",
          order: 200,
          values: { "security.sessionEncryption.enabled": false },
        }),
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.issues.map((issue) => issue.code)).toContain("managed-conflict");
    }
  });

  it("rejects an origin that contradicts the source scheme", () => {
    const result = resolveConfigProfile({
      base: base(),
      layers: [layer({ id: "x", origin: "project", source: "managed://p", values: { locale: "ru" } })],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.issues.map((issue) => issue.code)).toContain("origin-conflict");
  });
});

describe("config profile W-BC1: secrets and domain ownership", () => {
  it("redacts secret values in the effective dump and revision", () => {
    const left = base();
    left.provider.apiKey = "sk-live-LEAK-000000000000";
    const right = structuredClone(left);
    right.provider.apiKey = "sk-live-OTHER-111111111111";
    const layers = [layer({ id: "toggle", values: { "security.network.allowLoopback": true } })];
    const dumped = resolveConfigProfile({ base: left, layers });
    expect(dumped.ok).toBe(true);
    if (!dumped.ok) return;
    const dump = JSON.stringify(redactConfigSecrets(dumped.resolution.config));
    expect(dump).not.toContain("sk-live-LEAK");
    expect(dump).toContain("***");
    // Секрет не влияет на revision (в хеш идёт redacted-дерево).
    expect(computeConfigRevision(left)).toBe(computeConfigRevision(right));
  });

  it("never mutates a foreign domain directly: values go through setConfigValueSilent", () => {
    const files = ["profile-types.ts", "profile-validation.ts", "profile-resolve.ts", "profile-state.ts", "profile-file.ts"];
    for (const file of files) {
      const text = readFileSync(join(REPO_ROOT, "src", "config", file), "utf-8");
      expect(text, `${file} must not call def.set directly`).not.toMatch(/def\.set!?\(/);
      expect(text, `${file} must not assign provider.entries`).not.toMatch(/provider\.entries\s*=/);
    }
    const state = readFileSync(join(REPO_ROOT, "src", "config", "profile-resolve.ts"), "utf-8");
    expect(state).toContain("setConfigValueSilent");
  });
});
