// 6JCFQ9: надёжное исполнение плана — auto-advance не обходит done-gate,
// привязка проверок к шагу, обратная связь auto-advance-blocked, перекрытия
// шагов, запрет ретроактивного плана и удержание дрейфа.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { setLocale } from "../../src/i18n/index";
import type { ExecutionModule } from "../../src/modules/execution/module";
import { cleanupTestModule, createTestModule, writeTestFile } from "../plan-test-utils";

function planTool(execModule: ExecutionModule) {
  return execModule.getToolDefinitions().find((t) => t.name === "plan")!;
}

function mockCtx(sessionLog = { plan: () => {} }) {
  return {
    contextManager: { addMessage: () => {} },
    sessionLog,
  } as any;
}

describe("plan reliable execution (6JCFQ9)", () => {
  let tmpDir: string;
  let execModule: ExecutionModule;

  beforeEach(() => {
    setLocale("en");
    ({ tmpDir, execModule } = createTestModule("mma-plan-reliable-"));
  });
  afterEach(() => cleanupTestModule(tmpDir));

  it("auto-advance cannot close a behavioral step through file-exists", async () => {
    const res = await planTool(execModule).handler({}, {
      action: "create",
      title: "UI",
      steps: ["Add form to src/Button.tsx"],
      checks: ["file-exists:src/Button.tsx"],
      evidence: ["behavioral"],
    });
    expect(res.success).toBe(true);
    writeTestFile(tmpDir, "src/Button.tsx");
    execModule.getPlugin().onAfterTool!(
      mockCtx(),
      { name: "write_file", arguments: { path: "src/Button.tsx" } } as any,
      { success: true, output: "ok" } as any,
    );
    expect(execModule.getTracker()!.getStep(1)!.status).not.toBe("done");
  });

  it("auto-advance still closes a static file-exists step", async () => {
    const res = await planTool(execModule).handler({}, {
      action: "create",
      title: "Data",
      steps: ["Create src/data.ts"],
      checks: ["file-exists:src/data.ts"],
      evidence: ["static"],
    });
    expect(res.success).toBe(true);
    writeTestFile(tmpDir, "src/data.ts");
    execModule.getPlugin().onAfterTool!(
      mockCtx(),
      { name: "write_file", arguments: { path: "src/data.ts" } } as any,
      { success: true, output: "ok" } as any,
    );
    expect(execModule.getTracker()!.getStep(1)!.status).toBe("done");
  });

  it("does not bind a file check to a step without file tokens", async () => {
    const res = await planTool(execModule).handler({}, {
      action: "create",
      title: "Checks",
      steps: ["Run npm lint and tests"],
      checks: ["file-modified:router.tsx"],
    });
    expect(res.success).toBe(true);
    expect(res.output).toContain("does not match");
    const step = execModule.getTracker()!.getStep(1)!;
    expect(step.check).toMatch(/^manual:/);
    expect(step.evidence).toBe("behavioral");
    const done = await planTool(execModule).handler({}, {
      action: "update",
      step: 1,
      status: "done",
    });
    expect(done.success).toBe(false);
  });

  it("warns when extra checks are dropped during length repair", async () => {
    const res = await planTool(execModule).handler({}, {
      action: "create",
      title: "T",
      steps: ["Create src/a.ts", "Create src/b.ts"],
      checks: ["file-exists:src/a.ts", "file-exists:src/b.ts", "manual:extra check"],
      evidence: ["static", "static"],
    });
    expect(res.success).toBe(true);
    expect(res.output).toContain("manual:extra check");
    expect(res.output).toMatch(/dropped|extra/i);
    expect(execModule.getTracker()!.getPlan().steps).toHaveLength(2);
  });

  it("auto-advance-blocked nudges the model once and logs once", async () => {
    await planTool(execModule).handler({}, {
      action: "create",
      title: "UI",
      steps: ["Add form to src/Button.tsx"],
      checks: ["file-exists:src/Button.tsx"],
      evidence: ["behavioral"],
    });
    writeTestFile(tmpDir, "src/Button.tsx");
    const logEvents: string[] = [];
    const ctx = {
      contextManager: { addMessage: () => {} },
      sessionLog: {
        plan: (event: string, detail: string) => logEvents.push(`${event}:${detail}`),
      },
    };
    const hook = execModule.getPlugin();
    const call = { name: "write_file", arguments: { path: "src/Button.tsx" } } as any;
    hook.onAfterTool!(ctx as any, call, { success: true, output: "ok" } as any);
    hook.onAfterTool!(ctx as any, call, { success: true, output: "ok" } as any);

    expect(logEvents.filter((e) => e.startsWith("auto-advance-blocked"))).toHaveLength(1);
    const flushed: string[] = [];
    hook.onBeforeThink!({
      contextManager: { addMessage: (m: { content: string }) => flushed.push(m.content) },
    });
    const text = flushed.join(" ");
    expect(text).toContain("plan_step");
    expect(text).toContain("file-exists:src/Button.tsx");
  });

  it("rejects overlapping steps on create and re-plan", async () => {
    const overlap = await planTool(execModule).handler({}, {
      action: "create",
      title: "Forms",
      steps: [
        "Update src/forms/Form.tsx fields",
        "Update src/forms/Form.tsx submit",
      ],
      checks: [
        "file-modified:src/forms/Form.tsx",
        "file-modified:src/forms/Form.tsx",
      ],
    });
    expect(overlap.success).toBe(false);
    expect(overlap.output).toMatch(/overlap|same file/i);
    expect(execModule.getTracker()).toBeNull();

    const created = await planTool(execModule).handler({}, {
      action: "create",
      title: "T",
      steps: ["Create src/a.ts", "Create src/b.ts"],
      checks: ["file-exists:src/a.ts", "file-exists:src/b.ts"],
      evidence: ["static", "static"],
    });
    expect(created.success).toBe(true);
    const replanned = await planTool(execModule).handler({}, {
      action: "re-plan",
      steps: ["Update src/c.ts x", "Update src/c.ts y"],
      checks: ["file-modified:src/c.ts", "file-modified:src/c.ts"],
    });
    expect(replanned.success).toBe(false);
    expect(replanned.output).toMatch(/overlap|same file/i);
  });

  it("accounts for a retroactive plan on an existing file with a baseline", async () => {
    writeTestFile(tmpDir, "src/a.ts", "export const a = 1;\n");
    const retro = await planTool(execModule).handler({}, {
      action: "create",
      title: "Retro",
      steps: ["Create src/a.ts"],
      checks: ["file-exists:src/a.ts"],
      evidence: ["static"],
    });
    expect(retro.success).toBe(true);
    expect(retro.output).toMatch(/already existed|baseline/i);
    expect(execModule.getTracker()!.getStep(1)!.checkBaseline).toBeTruthy();
    const unchanged = await planTool(execModule).handler({}, {
      action: "update",
      step: 1,
      status: "done",
    });
    expect(unchanged.success).toBe(false);
    writeTestFile(tmpDir, "src/a.ts", "export const a = 2;\n");
    const changed = await planTool(execModule).handler({}, {
      action: "update",
      step: 1,
      status: "done",
    });
    expect(changed.success).toBe(true);
  });

  it("keeps the drift counter across aligned calls and blocks off-path writes", async () => {
    const created = await planTool(execModule).handler({}, {
      action: "create",
      title: "T",
      steps: ["Create src/a.ts", "Create src/b.ts"],
      checks: ["file-exists:src/a.ts", "file-exists:src/b.ts"],
      evidence: ["static", "static"],
    });
    expect(created.success).toBe(true);
    const plugin = execModule.getPlugin();
    const ctx = mockCtx();
    const off = { name: "write_file", arguments: { path: "src/other.ts" } } as any;
    const on = { name: "write_file", arguments: { path: "src/a.ts" } } as any;
    expect(plugin.onBeforeTool!(ctx, off)).toBe(true);
    expect(plugin.onBeforeTool!(ctx, on)).toBe(true);
    expect(plugin.onBeforeTool!(ctx, off)).toBe(true);
    const blocked = plugin.onBeforeTool!(ctx, off);
    expect(typeof blocked).toBe("string");
  });
});
