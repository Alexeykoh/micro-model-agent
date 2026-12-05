import { describe, it, expect, beforeEach } from "vitest";
import { setLocale } from "../../src/i18n/index";
import { estimateTokens } from "../../src/llm/token-counter";
import type { SkillMeta } from "../../src/modules/skills/loader";
import { SkillsModule } from "../../src/modules/skills/module";
import type { ToolContext } from "../../src/tools/types";
import { createLoadSkillTool } from "../../src/tools/load-skill";
import { createUnloadSkillTool } from "../../src/tools/unload-skill";

beforeEach(() => setLocale("en"));

const ctx = {} as ToolContext;
const skill = (name: string, content: string): SkillMeta => ({
  name,
  kind: "project",
  description: `${name} description`,
  keywords: [],
  content,
  sourcePath: `/tmp/${name}.md`,
});

describe("unloadSkillTool", () => {
  it("has a correct definition with the same core tag as load_skill", () => {
    const mod = new SkillsModule([skill("a", "a")], 1000);
    const tool = createUnloadSkillTool(mod);
    expect(tool.name).toBe("unload_skill");
    expect(tool.description).toBeTruthy();
    expect(tool.security.caps).toEqual([]);
    expect(tool.tags).toContain("core");
    expect(tool.parameters.properties).toHaveProperty("name");
    expect(tool.parameters.properties).toHaveProperty("all");
    expect(tool.parameters.required).toEqual([]);
  });

  it("lists loaded skills with token costs when called with no args", async () => {
    const mod = new SkillsModule([skill("next-expert", "next body")], 1000);
    const load = createLoadSkillTool(mod);
    const unload = createUnloadSkillTool(mod);
    await load.handler(ctx, { name: "next-expert" });

    const result = await unload.handler(ctx, {});
    expect(result.success).toBe(true);
    expect(result.output).toContain("next-expert");
    expect(result.output).toContain(String(estimateTokens("next body")));
    expect(result.output).toContain("all=true");
  });

  it("reports nothing to unload when no skill is loaded", async () => {
    const mod = new SkillsModule([skill("a", "a")], 1000);
    const result = await createUnloadSkillTool(mod).handler(ctx, {});
    expect(result.success).toBe(true);
    expect(result.output).toContain("nothing to unload");
  });

  it("unloads one skill, frees budget and removes its body from the prompt", async () => {
    const mod = new SkillsModule([skill("git-expert", "git body")], 1000);
    const load = createLoadSkillTool(mod);
    const unload = createUnloadSkillTool(mod);
    await load.handler(ctx, { name: "git-expert" });
    expect(mod.getLoadedBlock()?.content).toContain("git body");

    const before = mod.getBudget().used;
    const result = await unload.handler(ctx, { name: "git-expert" });

    expect(result.success).toBe(true);
    expect(result.output).toContain("git-expert");
    expect(mod.getLoaded()).toEqual([]);
    expect(mod.getBudget().used).toBe(0);
    expect(mod.getBudget().used).toBeLessThan(before);
    expect(mod.getLoadedBlock()).toBeNull();
  });

  it("rejects an unknown name with a fuzzy hint and errorMeta", async () => {
    const mod = new SkillsModule([skill("git-expert", "git body")], 1000);
    const load = createLoadSkillTool(mod);
    await load.handler(ctx, { name: "git-expert" });

    const result = await createUnloadSkillTool(mod).handler(ctx, { name: "git-exprt" });
    expect(result.success).toBe(false);
    expect(result.output).toContain("git-exprt");
    expect(result.output).toContain("git-expert");
    expect(result.errorMeta?.code).toBe("skill_not_loaded");
    expect(result.errorMeta?.retryable).toBe(true);
    expect(mod.getLoaded()).toHaveLength(1);
  });

  it("unloads every loaded skill with all=true", async () => {
    const mod = new SkillsModule(
      [skill("a-skill", "a body"), skill("b-skill", "b body")],
      1000,
    );
    const load = createLoadSkillTool(mod);
    const unload = createUnloadSkillTool(mod);
    await load.handler(ctx, { name: "a-skill" });
    await load.handler(ctx, { name: "b-skill" });

    const result = await unload.handler(ctx, { all: true });
    expect(result.success).toBe(true);
    expect(result.output).toContain("2");
    expect(mod.getLoaded()).toEqual([]);
    expect(mod.getBudget().used).toBe(0);
  });

  it("fails honestly on all=true when nothing is loaded", async () => {
    const mod = new SkillsModule([skill("a", "a")], 1000);
    const result = await createUnloadSkillTool(mod).handler(ctx, { all: true });
    expect(result.success).toBe(false);
    expect(result.output).toContain("nothing to unload");
  });

  it("reports the capped budget so the numbers match the load rejection", async () => {
    const mod = new SkillsModule([skill("a", "a")], 20000);
    const load = createLoadSkillTool(mod);
    const unload = createUnloadSkillTool(mod);
    await load.handler(ctx, { name: "a" });

    const result = await unload.handler(ctx, { name: "a" });
    expect(result.success).toBe(true);
    expect(result.output).toContain("6000");
    expect(result.output).not.toContain("20000");
  });

  it("frees a full budget so the skill the agent actually needs can load", async () => {
    // Реальный сценарий из сессии: next-скилл занял бюджет, дизайн-скилл не
    // грузится. Без unload_skill агент застревает и работает «напрямую».
    const next = skill("next-expert", "N".repeat(400));
    const design = skill("frontend-design", "D".repeat(400));
    const one = estimateTokens(next.content);
    const mod = new SkillsModule([next, design], Math.ceil(one * 1.5));
    const load = createLoadSkillTool(mod);
    const unload = createUnloadSkillTool(mod);

    expect((await load.handler(ctx, { name: "next-expert" })).success).toBe(true);
    const blocked = await load.handler(ctx, { name: "frontend-design" });
    expect(blocked.success).toBe(false);
    // Отказ обязан учить модели, что бюджет можно освободить.
    expect(blocked.output).toContain("unload_skill");

    expect((await unload.handler(ctx, { all: true })).success).toBe(true);
    const loaded = await load.handler(ctx, { name: "frontend-design" });
    expect(loaded.success).toBe(true);
    expect(mod.getLoaded().map((s) => s.name)).toEqual(["frontend-design"]);
    expect(mod.getLoadedBlock()?.content).toContain("D".repeat(400));
  });
});
