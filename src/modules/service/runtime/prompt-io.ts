/**
 * Сервисный `PromptIO`: интерактивные тулы (`question`/`approve`) спрашивают
 * через SSE-`question`, ответ приходит `POST /v1/tasks/:jobId/answer`.
 *
 * Job-режим prompt-тулы не регистрирует (вопросы запрещены, спека §5.2).
 * Interactive: статус задачи на висящем вопросе → `waiting_input`; резолв
 * возвращает `running` и эмитит `task.started {resumed:true}`.
 */
import type { SessionRunner } from "../../../core/bootstrap/session-runner";
import type { PromptIO } from "../../../tools/prompt-io";
import type { AskChoiceOptions, InputOption } from "../../../tools/user-input";
import { questionTool } from "../../../tools/question";
import { approveTool } from "../../../tools/approve";
import { registerOwnedTools } from "../../../core/module-host";
import { t } from "../../../i18n/index";
import type { AgentServiceState } from "../state";
import { logServiceDiagnostic } from "./diagnostics";
import { emitEvent } from "./emit";
import type { TaskRecord } from "./task-registry";

let questionSeq = 0;

/** TTL висящего вопроса: дальше ход получает пустой ответ, а не висит вечно. */
export const QUESTION_TTL_MS = 30 * 60_000;
/** Кап одновременно висящих вопросов на процесс (защита от роста памяти). */
export const MAX_PENDING_QUESTIONS = 100;

/** Монотонный id висящего вопроса без коллизий. */
function nextQuestionId(): string {
  questionSeq += 1;
  return `q${Date.now().toString(36)}-${questionSeq}`;
}

/** Приводит ответ клиента к массиву индексов (`-1` = «свой ответ» сохраняется). */
function toIndexes(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  const out: number[] = [];
  for (const item of value) {
    const n = typeof item === "number" ? item : Number(item);
    if (Number.isInteger(n) && n >= -1) out.push(n);
  }
  return out;
}

/** Приводит ответ клиента к строке. */
function toText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value == null) return "";
  return String(value);
}

/** Почему вопрос снят без ответа: TTL или вытеснение по капу. */
interface DroppedQuestion {
  operation: "service.question.expire" | "service.question.evict";
  cause: string;
  messageKey: "service.question_expired" | "service.question_evicted";
}

/**
 * Снимает висящий вопрос: таймер, карта, промис; `false` — уже снят/чужой.
 * `dropped` — вопрос исчез без ответа: это деградация доставки, а не тишина.
 */
function settleQuestion(
  s: AgentServiceState,
  id: string,
  value: unknown,
  dropped?: DroppedQuestion,
): boolean {
  const pending = s.pendingQuestions.get(id);
  if (!pending) return false;
  s.pendingQuestions.delete(id);
  if (pending.timer) clearTimeout(pending.timer);
  // Сигнал/видимая строка — до продолжения хода: клиент узнаёт причину раньше,
  // чем придёт следующий `task.*`, иначе объяснение догоняло бы результат.
  if (dropped) reportDroppedQuestion(s, id, pending, dropped);
  pending.resolve(value);
  resumeTask(s, pending.taskId);
  return true;
}

/** Сигнал `delivery_degraded` + одна видимая строка клиенту (INV-15, §3.7). */
function reportDroppedQuestion(
  s: AgentServiceState,
  id: string,
  pending: { sessionId?: string; taskId?: string },
  dropped: DroppedQuestion,
): void {
  logServiceDiagnostic(
    s,
    "delivery_degraded",
    {
      source: "module:service",
      operation: dropped.operation,
      kind: "degraded",
      cause: dropped.cause,
      recoverable: true,
      detail: { questionId: id, ...(pending.taskId ? { taskId: pending.taskId } : {}) },
    },
    pending.sessionId,
  );
  const rec = pending.taskId ? s.tasks.get(pending.taskId) : undefined;
  if (rec) emitEvent(s, rec, "error", { message: t(dropped.messageKey) });
}

/** Возвращает задачу из `waiting_input` в `running` после ответа/истечения. */
function resumeTask(s: AgentServiceState, taskId: string | undefined): void {
  const rec = taskId ? s.tasks.get(taskId) : undefined;
  if (rec?.status !== "waiting_input") return;
  s.tasks.update(rec.jobId, { status: "running" });
  emitEvent(s, rec, "task.started", { resumed: true });
}

/** Вытесняет самый старый висящий вопрос, если кап превышен. */
function evictOverflow(s: AgentServiceState): void {
  while (s.pendingQuestions.size > s.maxPendingQuestions) {
    const oldest = s.pendingQuestions.keys().next().value;
    if (oldest === undefined) return;
    settleQuestion(s, oldest, undefined, {
      operation: "service.question.evict",
      cause: `oldest pending question evicted (cap ${s.maxPendingQuestions})`,
      messageKey: "service.question_evicted",
    });
  }
}

/** Вешает висящий вопрос, эмитит `question`/`task.waiting_input`, резолвится ответом. */
function ask<T>(
  s: AgentServiceState,
  task: TaskRecord,
  payload: Record<string, unknown>,
  coerce: (value: unknown) => T,
): Promise<T> {
  return new Promise((resolve) => {
    const id = nextQuestionId();
    const timer = setTimeout(
      () =>
        settleQuestion(s, id, undefined, {
          operation: "service.question.expire",
          cause: `question expired after ${s.questionTtlMs}ms without an answer`,
          messageKey: "service.question_expired",
        }),
      s.questionTtlMs,
    );
    (timer as { unref?: () => void }).unref?.();
    s.pendingQuestions.set(id, {
      resolve: (value) => resolve(coerce(value)),
      sessionId: task.sessionId,
      taskId: task.jobId,
      timer,
    });
    evictOverflow(s);
    s.tasks.update(task.jobId, { status: "waiting_input" });
    emitEvent(s, task, "question", { id, ...payload });
    emitEvent(s, task, "task.waiting_input", { id });
  });
}

/** Сервисный `PromptIO` для конкретной задачи (вопросы тегируются taskId). */
export function servicePromptIO(s: AgentServiceState, task: TaskRecord): PromptIO {
  return {
    askText(question) {
      return ask(s, task, { text: question, kind: "text" }, toText);
    },
    askChoice(question, options: InputOption[], opts: AskChoiceOptions = {}) {
      return ask(
        s,
        task,
        {
          text: question,
          kind: "choice",
          options: options.map((o) => o.label ?? String(o)),
          multiple: !!opts.multiple,
          allowCustom: !!opts.allowCustom,
        },
        toIndexes,
      );
    },
  };
}

/** Регистрирует prompt-тулы в реестре раннера и ставит `PromptIO` (interactive). */
export function installServicePromptIO(
  s: AgentServiceState,
  task: TaskRecord,
  runner: SessionRunner,
): PromptIO {
  registerOwnedTools(
    runner.registry,
    [questionTool, approveTool]
      .filter((tool) => !runner.registry.has(tool.name))
      .map((tool) => ({ tool, owner: "core" })),
  );
  const io = servicePromptIO(s, task);
  runner.agent.setPromptIO(io);
  return io;
}

/**
 * Резолвит все висящие вопросы задачи через `undefined` (тул прочтёт пусто/`[]`).
 * Звать при отмене/abort задачи, иначе `agent.run` навсегда ждёт `PromptIO` и
 * слот сессии не освобождается.
 */
export function cancelTaskQuestions(s: AgentServiceState, taskId: string): void {
  const ids: string[] = [];
  for (const [id, q] of s.pendingQuestions) {
    if (q.taskId === taskId) ids.push(id);
  }
  for (const id of ids) settleQuestion(s, id, undefined);
}

/**
 * Закрывает висящий вопрос ответом; `false` — id неизвестен **или** вопрос
 * принадлежит другой задаче/сессии (чужой вопрос не разблокирует чужой ход).
 */
export function resolveAnswer(
  s: AgentServiceState,
  id: string,
  value: unknown,
  owner?: { taskId?: string; sessionId?: string },
): boolean {
  const pending = s.pendingQuestions.get(id);
  if (!pending) return false;
  if (owner?.taskId !== undefined && pending.taskId !== owner.taskId) return false;
  if (owner?.sessionId !== undefined && pending.sessionId !== owner.sessionId) return false;
  return settleQuestion(s, id, value);
}
