/** Тул прогона именованного YAML-пайплайна (DAG субагентов). */
import { t } from "../i18n/index";
import type { ToolDefinition, ToolContext } from "./types";
import type { PromptBlock } from "../core/types";
import { PipelineEngine } from "../modules/pipelines/engine";
import { PipelineParser } from "../modules/pipelines/parser";
import { TemplateEngine } from "../modules/pipelines/template";
import { Agent } from "../core/agent";
import { ContextManager } from "../core/context/manager";
import { PluginManager } from "../modules/plugins/manager";
import { HallucinationDetector } from "../core/hallucination/detector";
import { logSecurityBlock } from "../modules/security/audit-log";
import { getSessionSecurityConfig } from "../modules/security/session-isolation";
import { randomUUID } from "node:crypto";
import {
  finishSubagentRun,
  registerSubagentRun,
  setSubagentRunStop,
} from "./subagent-registry";

/** Максимум параллельных шагов / попыток шага. */
const MAX_CONCURRENT = 3;
const MAX_ATTEMPTS = 3;

/** Минимальный контракт шагового агента (реальный Agent и тестовый мок). */
interface StepAgent {
  run(task: string): Promise<{ success: boolean; text: string; error?: string }>;
  shutdown?(sessionId?: string, stopSubagents?: boolean): void;
}

/** Прогоняет шаг пайплайна субагентом с ретраями (параметры/выходы — в промпт). */
async function runStep(
  ctx: ToolContext,
  step: { id: string; agent: string; prompt: string },
  params: Record<string, string>,
  outputs: Record<string, { output: string }>,
): Promise<{ ok: boolean; output: string; error?: string }> {
  const prompt = TemplateEngine.render(step.prompt, params, outputs);
  let lastError = "";
  // Шаг пайплайна — такой же субагент: регистрируем в реестре, иначе stop
  // сессии его не достанет (7RT8E5). agentFactory — тестовый шов, как у subagent.
  const runId = `pipeline-${randomUUID().slice(0, 12)}`;
  registerSubagentRun({
    runId,
    parentSessionId: ctx.sessionId,
    task: step.prompt,
    agent: step.agent,
    startedAt: Date.now(),
  });
  let subAgent: StepAgent | undefined;
  const stop = (): void => subAgent?.shutdown?.(ctx.sessionId, false);
  setSubagentRunStop(runId, stop);
  const onAbort = (): void => stop();
  ctx.abortSignal?.addEventListener("abort", onAbort, { once: true });

  try {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      try {
        // Свой контекст шага пайплайна; project-леджер (contextBudget.notesPath)
        // намеренно НЕ подключается — шаг не делит durable адреса с хост-агентом.
        const subContextManager = new ContextManager(
          ctx.config.contextWindow,
          ctx.config.contextBudget,
        );
        const subPluginManager = new PluginManager();
        const systemPrompt: PromptBlock = {
          content: `You are a pipeline step agent ("${step.agent}"). Complete the given task using the available tools.`,
          priority: "critical",
          essential: true,
          estimatedTokens: 80,
        };
        const subDeps = {
          config: ctx.config,
          llmProvider: ctx.llmProvider!,
          toolExecutor: ctx.toolExecutor!,
          pluginManager: subPluginManager,
          contextManager: subContextManager,
          hallucinationDetector: new HallucinationDetector(ctx.baseDir, ctx.llmProvider!),
          logger: ctx.logger,
          baseDir: ctx.baseDir,
          scope: ctx.scope,
          recursionDepth: (ctx.recursionDepth ?? 0) + 1,
          promptBlocks: [systemPrompt],
        };
        const agent: StepAgent = (ctx.agentFactory ?? ((d: unknown) => new Agent(d as never)))(
          subDeps,
        );
        subAgent = agent;
        const result = await agent.run(prompt);
        if (result.success) {
          return { ok: true, output: result.text };
        }
        lastError = result.error || "no output";
      } catch (e: unknown) {
        lastError = e instanceof Error ? e.message : String(e);
      }
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
    return { ok: false, output: "", error: lastError };
  } finally {
    ctx.abortSignal?.removeEventListener("abort", onAbort);
    finishSubagentRun(runId, {
      status: ctx.abortSignal?.aborted ? "interrupted" : lastError ? "failed" : "done",
      endedAt: Date.now(),
    });
  }
}

/** Запускает DAG субагентов в порядке зависимостей. Параметры: name, yaml, params. */
export const pipelineRunTool: ToolDefinition = {
  name: "pipeline_run",
  security: { caps: [{ subagent: true }] },
  icon: "▶️",
  description:
    "Run a named pipeline with YAML definition. Creates a DAG of sub-agents that execute in dependency order.",
  tags: ["shell"],
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Pipeline name" },
      yaml: { type: "string", description: "Pipeline YAML definition with steps" },
      params: { type: "object", description: "Template params for {key} placeholders" },
    },
    required: ["name", "yaml"],
  },
  handler: async (ctx, args) => {
    const name = String(args.name || "");
    const yaml = String(args.yaml || "");
    const params = (args.params as Record<string, string>) || {};

    if (!yaml) {
      return { success: false, output: t("pipeline.invalid") };
    }

    if (!ctx.llmProvider || !ctx.toolExecutor) {
      return {
        success: false,
        output: t("tool.pipeline_cannot_run"),
      };
    }

    const securityConfig = ctx.sessionContext
      ? getSessionSecurityConfig(ctx.config, ctx.sessionContext)
      : ctx.config.security;
    const maxDepth = securityConfig?.maxRecursionDepth ?? 3;
    // Глубина — на SHARED-контексте исполнителя (вложенные субагенты/пайплайны
    // читают её там); `ctx.recursionDepth` снапшотится раз и не инкрементится,
    // поэтому старый гард не срабатывал. Зеркало subagent.ts.
    const executor = ctx.toolExecutor;
    const currentDepth = executor?.getRecursionDepth?.() ?? ctx.recursionDepth ?? 0;
    if (currentDepth >= maxDepth) {
      logSecurityBlock(
        ctx.sessionId,
        "bash_command",
        `Maximum recursion depth (${maxDepth}) exceeded`,
        name,
      );
      return {
        success: false,
        output: `[SECURITY BLOCKED] Maximum pipeline recursion depth (${maxDepth}) exceeded`,
      };
    }

    // Свежий движок на вызов: module-level синглтон сбрасывался конкурентными
    // вызовами (параллельные сабагенты делят исполнитель) и портил состояние шагов.
    const engine = new PipelineEngine();
    executor?.setRecursionDepth?.(currentDepth + 1);
    try {
      const pipeline = PipelineParser.parse(yaml);
      const order = engine.resolveDependencies(pipeline.steps);
      const completed = new Set<string>();
      const outputs: Record<string, { output: string }> = {};
      const logs: string[] = [];
      const failed = new Set<string>();

      while (completed.size < pipeline.steps.length) {
        const ready = engine
          .getReadySteps(pipeline.steps, completed)
          .filter((s) => !failed.has(s.id));
        if (ready.length === 0) {
          if (failed.size > 0) break;
          throw new Error(t("pipeline.circular", { stepId: order.join(", ") }));
        }

        const batch = ready.slice(0, MAX_CONCURRENT);
        const results = await Promise.all(batch.map((step) => runStep(ctx, step, params, outputs)));

        for (let i = 0; i < batch.length; i++) {
          const step = batch[i];
          const result = results[i];
          if (result.ok) {
            completed.add(step.id);
            outputs[step.id] = { output: result.output };
            engine.setStepStatus(step.id, "done");
            logs.push(`  ✓ ${step.id}: ${result.output.split("\n")[0]}`);
          } else {
            failed.add(step.id);
            engine.setStepStatus(step.id, "failed");
            logs.push(`  ✗ ${step.id}: ${result.error}`);
          }
        }

        if (failed.size > 0) break;
      }

      if (failed.size > 0) {
        return {
          success: false,
          output: t("tool.pipeline_failed", {
            name: pipeline.name,
            done: String(completed.size),
            total: String(pipeline.steps.length),
            logs: logs.join("\n"),
          }),
        };
      }

      return {
        success: true,
        output: t("tool.pipeline_completed", {
          name: pipeline.name,
          steps: String(completed.size),
          logs: logs.join("\n"),
        }),
      };
    } catch (e: unknown) {
      const message = e instanceof Error ? e.message : String(e);
      return { success: false, output: t("tool.pipeline_error", { error: message }) };
    } finally {
      executor?.setRecursionDepth?.(currentDepth);
    }
  },
};
