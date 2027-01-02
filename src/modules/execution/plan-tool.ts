// Тулы плана: plan / plan_step / todo / verify + зависимости через deps-замыкания.
import type { ToolContext, ToolDefinition } from "../../tools/types";
import type { NetworkSecurityConfig } from "../../config/types";
import { t } from "../../i18n/index";
import type { Plan, StepEvidence, StepKind } from "./planner";
import type { PlanTracker } from "./tracker";
import type { PlanStore } from "./plan-store";
import type { StepVerifier } from "./verifier";
import { dispatchPlanAction } from "./plan-actions";
import { updatePlanStep } from "./step-update";
import { runTodo } from "./plan-tool-todo";

/** Зависимости тулов плана: стор, верификатор, трекер, гейты, парсеры, baseDir. */
export interface PlanToolDeps {
  store: PlanStore;
  verifier: StepVerifier;
  trackerRef: { current: PlanTracker | null };
  preserveActive(): void;
  setPlan(plan: Plan): void;
  /** Персистит мутацию плана: глобальный active.json И слот активной сессии.
   *  Прямой `store.saveActive` оставлял слот сессии протухшим (после reload
   *  сайдбар показывал старые статусы шагов). */
  persistPlan(plan: Plan): void;
  /** Запоминает завершённый план, чтобы финальный аудит проверил его после
   *  очистки трекера авто-архивом. */
  recordCompleted(plan: Plan): void;
  /** Забывает завершённый план (abort/delete/purge). */
  clearCompleted(): void;
  hasStepDeliverables(step: { description: string }): boolean;
  missingStepDeliverables(step: { description: string }): string[];
  stillExistingDeliverables(step: { description: string }): string[];
  parseKinds(
    args: Record<string, unknown>,
    steps: string[],
  ): { kinds: StepKind[] | null; error: string | null };
  /** Валидирует пер-шаговые контракты верификации (ОБЯЗАТЕЛЬНЫ на create и
   *  re-plan, 1:1 к шагам). Префиксы — см. plan-checks.ts. */
  parseChecks(
    args: Record<string, unknown>,
    steps: string[],
  ): { checks: string[] | null; error: string | null; warnings: string[]; downgraded?: number[] };
  /** Декларация класса доказательства (1:1 со steps). Необязательна для
   *  back-compat тестов и старых планов: без неё шаги считаются static. */
  parseEvidence?(
    args: Record<string, unknown>,
    steps: string[],
  ): { evidence: StepEvidence[] | null; error: string | null; warnings?: string[] };
  getTaskText(ctx: ToolContext | undefined): string;
  /** Модельно-видимое actionable-сообщение «нет активного плана». */
  noActivePlanMessage(): string;
  /** Файлы, которые последний write/edit пометил компиляторно-битыми (из
   *  состояния execution-плагина). Done-gate реджектит, пока файлы шага здесь. */
  typecheckFailures: ReadonlyMap<string, string>;
  baseDir: string;
  /** Сетевая политика для `browser:`-проверок (SSRF/deny). */
  networkSecurity?: NetworkSecurityConfig;
  /** Проверяет, трекался ли файл как удалённый агентом (ConsistencyCheck).
   *  Нужно авто-свитчу для подтверждения: модель реально удалила файл (через
   *  delete_file или bash rm) перед сменой kind на delete. */
  wasFileDeleted?(path: string): boolean;
}

/**
 * Определения тулов plan / todo / verify для execution-модуля. Хендлеры
 * вынесены дословно из ExecutionModule.getToolDefinitions() — весь доступ к
 * состоянию идёт через `deps`-замыкания (трекер и стор принадлежат модулю).
 */
export function createPlanToolDefinitions(deps: PlanToolDeps): ToolDefinition[] {
  return [
    {
      name: "plan",
      security: { caps: [] },
      icon: "📋",
      tags: ["core"],
      alwaysOn: true,
      description:
        'Multi-step plans: create/update/show/abort/list/switch/re-plan/delete/purge. Steps: concrete file paths/commands. Checks (1:1): "file-exists:<path>", "file-modified:<path>", "command:<cmd>" (output proves effect), "http:<url>", "browser:<url>", "web-build:<dir>", "manual:<text>"; omit to self-certify. Evidence (1:1): "behavioral" (default) or "static" (compile/file only).',
      parameters: {
        type: "object",
        properties: {
          action: {
            type: "string",
            enum: [
              "create",
              "update",
              "show",
              "abort",
              "list",
              "switch",
              "re-plan",
              "delete",
              "purge",
            ],
          },
          title: { type: "string" },
          steps: { type: "array", items: { type: "string" } },
          checks: {
            type: "array",
            items: { type: "string" },
            description:
              '1:1 with steps: "file-exists:<path>", "file-modified:<path>", "command:<cmd>", "http:<url>", "browser:<url>", "web-build:<dir>", "manual:<text>".',
          },
          evidence: {
            type: "array",
            items: { type: "string", enum: ["static", "behavioral"] },
            description:
              '1:1: "behavioral" (default) or "static" (compile/file only).',
          },
          step: { type: "number" },
          status: { type: "string", enum: ["done", "failed", "skipped"] },
          note: { type: "string" },
          id: { type: "string", description: "Plan id (for switch action)" },
        },
        required: ["action"],
      },
      handler: async (ctx, args) => {
        const action = String(args.action);
        // Диспетчер по действию: по одной функции на action (plan-actions.ts).
        const result = dispatchPlanAction(action, deps, ctx, args);
        if (result !== null) return result;
        return {
          success: false,
          output: t("plan.unknown_action", { action }),
        };
      },
    },
    {
      name: "plan_step",
      security: { caps: [] },
      icon: "📋",
      tags: ["core"],
      alwaysOn: true,
      description:
        'Mark ONE plan step done/failed/skipped: step=N status=done|failed|skipped (optional note). Prefer over plan update. Verifies the step check on done.',
      parameters: {
        type: "object",
        properties: {
          step: { type: "number", description: "Step number to update" },
          status: { type: "string", enum: ["done", "failed", "skipped"] },
          note: { type: "string" },
        },
        required: ["step"],
      },
      handler: async (ctx, args) => {
        if (!deps.trackerRef.current) {
          return { success: false, output: deps.noActivePlanMessage() };
        }
        if (args.step === undefined || args.step === null || Number.isNaN(Number(args.step))) {
          return { success: false, output: t("plan.step_required") };
        }
        return updatePlanStep(deps, ctx, args);
      },
    },
    {
      name: "todo",
      security: { caps: [] },
      icon: "☑️",
      tags: ["core"],
      description:
        "Manage sub-tasks within current plan step. Use to break down complex steps into smaller tasks. Mark done by subtask ids from todo list (ids=[...]) — reliable; matching by text is a fallback.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "done", "list"] },
          items: { type: "array", items: { type: "string" } },
          ids: {
            type: "array",
            items: { type: "number" },
            description: "Subtask ids to mark done (see todo list output). Preferred over items.",
          },
        },
        required: ["action"],
      },
      handler: async (_ctx, args) => runTodo(deps, args),
    },
    {
      name: "verify",
      security: { caps: [] },
      icon: "✅",
      tags: ["core"],
      description:
        "Run verification for the current step. Checks files mentioned in the step description.",
      parameters: {
        type: "object",
        properties: {
          step: { type: "number", description: "Step number to verify" },
        },
      },
      handler: async (_ctx, args) => {
        if (!deps.trackerRef.current) return { success: false, output: deps.noActivePlanMessage() };
        const tracker = deps.trackerRef.current;
        const step = args.step ? tracker.getStep(Number(args.step)) : tracker.getCurrentStep();
        if (!step) return { success: false, output: t("plan.step_not_found") };
        const result = await deps.verifier.verifyStep(step.description, step.kind);
        if (result.noFiles) {
          return {
            success: true,
            output: t("verify.no_files", { step: String(step.id) }),
          };
        }
        return {
          success: result.passed,
          output: result.passed
            ? t("verify.passed")
            : t("verify.failed", {
                details: result.failed.map((f) => f.message).join("; "),
              }),
        };
      },
    },
  ];
}
