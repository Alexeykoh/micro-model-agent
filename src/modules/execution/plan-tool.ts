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
        'Create, update, show, abort, list, switch, delete, purge, or re-plan multi-step plans.\n\nActions:\n- create: Start a new plan. Previous active plan is auto-preserved: incomplete → draft, complete → archive.\n- update: Mark step status (done/failed/skipped). To change the plan\'s steps use "re-plan" (keeps completed steps) or "create".\n- show: Print current plan checklist.\n- abort: Archive the current plan (or the plan given by id) and clear the active slot.\n- list: Show all plans (active, drafts, archived) with progress.\n- switch: Make a different plan active (by plan id).\n- re-plan: Iterative replanning: keep completed steps, replace remaining with new steps.\n- delete: Permanently delete a plan by id (plan delete id=plan_xxx).\n- purge: Delete ALL plans (active, drafts, archived).\n\nFor a new project, install dependencies before writing source and initialize the framework before app code.\n\nWrite CONCRETE steps with exact file paths and commands:\n- Specify WHICH files to create with exact paths (e.g. "create src/components/Header.tsx with navigation and logo")\n- Specify WHICH packages to install (e.g. "run npm install react react-dom")\n- Specify WHICH CLI commands to run with exact arguments\n- Each step should include at least one file extension (.ts, .tsx, .json, etc.) or a command verb (install, create, build, run, add, init)\n- Good: "Создать src/components/Header.tsx с навигацией и логотипом"\n- Bad: "Настройка проекта" (too vague — what exactly needs to be configured?)\n- Steps that REMOVE files need no extra flag: create/delete intent is detected automatically from what the agent actually does.\n- Every step may carry a verification contract: pass "checks" aligned 1:1 with "steps". Also pass "evidence" aligned 1:1: "behavioral" for steps that change observable behavior/UI (static proof is rejected on done), "static" otherwise. Decide from what the step does, not from words in its description. Each check is "file-exists:<path>" (verified automatically on done), "file-modified:<path>" (verified automatically on done: content must differ from the snapshot at plan creation — use when editing an existing file), "command:<exact command>" (run it before done; exit 0 alone is not evidence — the output must show the effect), "http:<url>[~marker]" or "browser:<url>[~marker]" (probe on done), "web-build:<dir>" (built CSS + non-empty index.html verified on done), or "manual:<what to check by eye>". Checks are RECOMMENDED, not required: omit them and each step self-certifies; a length mismatch is auto-repaired (missing steps get "manual:", extras are dropped). Example: steps ["Create src/a.ts with X"] + checks ["file-exists:src/a.ts"].',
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
              'Optional on create/re-plan, aligned 1:1 with steps. One contract per step: "file-exists:<path>", "file-modified:<path>" (content must differ from the snapshot at plan creation — use when editing an existing file), "command:<cmd>" (self-certified: the output must prove the effect, a silent exit 0 is not evidence), "http:<url>[~marker]", "browser:<url>[~marker]", "web-build:<dir>" or "manual:<text>". Omit entirely to let each step self-certify; a length mismatch is auto-repaired.',
          },
          evidence: {
            type: "array",
            items: { type: "string", enum: ["static", "behavioral"] },
            description:
              'Optional on create/re-plan, aligned 1:1 with steps. Declare "static" explicitly ONLY for a step whose result is fully proven by compilation/file contents. Missing value means "behavioral": static checks (file-exists/file-modified/build) are rejected on done. The model decides from the step itself, not from wording. Do not downgrade behavioral to static on re-plan.',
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
        'Mark ONE plan step done/failed/skipped: plan_step step=N status=done|failed|skipped (note="..." optional). Prefer this over "plan update" — no action parameter to confuse. The step\'s check contract is verified automatically on done ("file-exists:"/"file-modified:" hard-verified, "web-build:" reads the built CSS/HTML, "command:"/"manual:" self-certified — make command output prove the effect, a silent exit 0 is not evidence).',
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
