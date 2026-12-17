// Ручной тумблер скиллов из веба: загрузка/выгрузка в сессии и запрет
// автозагрузки после принудительного выключения.
import { describe, it, expect } from "vitest";
import { SkillsModule } from "../src/modules/skills/module";
import type { SkillMeta } from "../src/modules/skills/loader";

const alpha: SkillMeta = {
  name: "alpha",
  kind: "project",
  description: "alpha skill",
  keywords: ["alpha", "beta"],
  content: "alpha body",
  sourcePath: "/skills/alpha.md",
};

const beta: SkillMeta = {
  name: "beta",
  kind: "global",
  description: "beta skill",
  keywords: [],
  content: "beta body",
  sourcePath: "/skills/beta.md",
};

describe("SkillsModule.setSkillLoaded", () => {
  it("loads and unloads a skill inside one session without touching another", () => {
    const module = new SkillsModule([alpha, beta], 10_000);
    expect(module.setSkillLoaded("ses_a", "alpha", true)).toEqual({ ok: true });
    expect(module.getSessionLoaded("ses_a").map((s) => s.name)).toEqual(["alpha"]);
    expect(module.getSessionLoaded("ses_b")).toEqual([]);
    expect(module.getLoaded()).toEqual([]);

    expect(module.setSkillLoaded("ses_a", "alpha", false)).toEqual({ ok: true });
    expect(module.getSessionLoaded("ses_a")).toEqual([]);
    expect(module.setSkillLoaded("ses_a", "beta", true)).toEqual({ ok: true });
    expect(module.getSessionLoaded("ses_a").map((s) => s.name)).toEqual(["beta"]);
  });

  it("is idempotent and reports an unknown skill", () => {
    const module = new SkillsModule([alpha], 10_000);
    expect(module.setSkillLoaded("ses_a", "alpha", true)).toEqual({ ok: true });
    expect(module.setSkillLoaded("ses_a", "alpha", true)).toEqual({ ok: true });
    expect(module.setSkillLoaded("ses_a", "alpha", false)).toEqual({ ok: true });
    expect(module.setSkillLoaded("ses_a", "alpha", false)).toEqual({ ok: true });
    expect(module.setSkillLoaded(null, "nope", true).error).toBe("not_found");
  });

  it("suppressed skill is not auto-loaded until re-enabled manually", () => {
    const module = new SkillsModule([alpha], 10_000);
    const session = module.fork("ses_a");
    expect(module.setSkillLoaded("ses_a", "alpha", false)).toEqual({ ok: true });
    const hook = session.getPlugin().onBeforeThink;
    hook?.({
      lastUserMessage: "alpha beta please",
      iteration: 1,
      onMeta: () => {},
      sessionLog: { directive: () => {} },
    } as never);
    expect(session.getLoaded()).toEqual([]);

    expect(module.setSkillLoaded("ses_a", "alpha", true)).toEqual({ ok: true });
    expect(session.getLoaded().map((s) => s.name)).toEqual(["alpha"]);
  });
});
