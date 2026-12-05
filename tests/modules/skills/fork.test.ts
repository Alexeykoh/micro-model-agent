// По-сессионная изоляция: форки делят каталог, но не загруженные тела.
import { describe, expect, it } from "vitest";
import { SkillsModule } from "../../../src/modules/skills/module";
import type { SkillMeta } from "../../../src/modules/skills/loader";
import { SkillUsage } from "../../../src/modules/skills/usage";

const skill = (name: string, content: string): SkillMeta => ({
  name,
  kind: "project",
  description: `${name} description`,
  keywords: [],
  content,
  sourcePath: `/tmp/${name}.md`,
});

describe("SkillsModule.fork", () => {
  it("isolates loaded skills and budget between sessions", () => {
    const template = new SkillsModule([skill("a", "a body"), skill("b", "b body")], 1000);
    const a = template.fork();
    const b = template.fork();

    expect(a.loadByName("a").success).toBe(true);
    expect(a.getLoaded().map((s) => s.name)).toEqual(["a"]);
    expect(b.getLoaded()).toEqual([]);
    expect(b.getBudget().used).toBe(0);
    expect(b.loadByName("a").success).toBe(true);
    expect(a.unload("a")).toBe(true);
    expect(b.getLoaded().map((s) => s.name)).toEqual(["a"]);
  });

  it("shares the catalog and usage counters across forks", () => {
    const usage = new SkillUsage("/tmp/mma-skills-fork-usage");
    const template = new SkillsModule([skill("a", "a body")], 1000, undefined, usage);
    const a = template.fork();
    const b = template.fork();

    expect(a.getAvailable()).toBe(b.getAvailable());
    a.loadByName("a");
    expect(usage.topNames(5)).toContain("a");
    expect(b.findByName("a")?.name).toBe("a");
  });

  it("propagates a catalog rescan to forks lazily", () => {
    const template = new SkillsModule([skill("a", "a body"), skill("b", "b body")], 1000);
    const session = template.fork();
    expect(session.loadByName("a").success).toBe(true);
    expect(session.getBudget().used).toBeGreaterThan(0);

    template.reload(() => [skill("b", "b body")]);

    expect(session.getLoaded()).toEqual([]);
    expect(session.getBudget().used).toBe(0);
    expect(session.getPromptBlocks().some((b) => b.content.includes("a body"))).toBe(false);
  });

  it("shares health state through the catalog", () => {
    const template = new SkillsModule([skill("a", "a body")], 1000);
    const session = template.fork();
    expect(session.health().status).toBe("ok");

    expect(() => template.reload(() => { throw new Error("scan failed"); })).toThrow();
    expect(session.health()).toEqual({ status: "degraded", reason: "skills rescan failed: scan failed" });
  });
});
