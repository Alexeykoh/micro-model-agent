/**
 * Терминальный исход задачи в журнал сессии.
 *
 * Стартовая запись `service_task` пишется при запуске (`tasks-runner.ts`).
 * Здесь — ровно один финальный исход `succeeded|failed|cancelled|timeout`
 * с длительностью. Поля `status`/`duration` уже есть в `SessionLogEntry`,
 * поэтому формат записи не расширяется. Журнал best-effort: его сбой не
 * роняет ход (как и у стартовой записи).
 */
import type { AgentServiceState } from "../state";
import type { TaskRecord, TaskStatus } from "./task-registry";

/** Терминальные статусы задачи — те, что имеет смысл писать в журнал. */
export type TerminalTaskStatus = Extract<TaskStatus, "succeeded" | "failed" | "cancelled" | "timeout">;

/**
 * Пишет терминальный `service_task` в журнал сессии задачи.
 * @param s состояние сервиса (раннер ищется в пуле по sessionId);
 * @param task запись задачи;
 * @param status терминальный исход;
 * @param detail тип проблемы для failed/timeout (без сырого текста ошибки).
 */
export function logTaskOutcome(
  s: AgentServiceState,
  task: TaskRecord,
  status: TerminalTaskStatus,
  detail?: string,
): void {
  const runner = s.pool.getRunner(task.sessionId);
  // Раннера может не быть (отмена в очереди, runner unavailable): пишем через
  // менеджер только если его активная сессия — ровно эта задача.
  const manager =
    runner?.sessionManager ??
    (s.deps.sessionManager?.getActive() === task.sessionId ? s.deps.sessionManager : undefined);
  if (!manager) return;
  const started = Date.parse(task.startedAt ?? task.createdAt);
  const duration = Number.isFinite(started) ? Math.max(0, Date.now() - started) : 0;
  const parts = [`task ${task.jobId} (${task.mode})`, `status=${status}`];
  if (detail) parts.push(`error=${detail}`);
  try {
    manager.appendLog({
      ts: new Date().toISOString(),
      type: "service_task",
      source: "module:service",
      module: "service",
      content: parts.join(" "),
      jobId: task.jobId,
      status,
      duration,
    });
  } catch {
    /* журнал best-effort: не роняем ход из-за аудита */
  }
}
