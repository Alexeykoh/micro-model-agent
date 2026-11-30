/**
 * Фоновая работа bootstrap: шаги, которые не должны задерживать первый ответ UI.
 *
 * Раньше buildIndex, discovery MCP, startup-проба модели и проверки PATH
 * выполнялись в ожидаемом пути `bootstrap()`, и первый HTTP-ответ веб-поверхности
 * ждал их все (~15 с на холодном старте). Хелпер даёт этим шагам один владелец:
 * он запускает работу, не блокируя старт, и оставляет запись о резолве/отказе —
 * INV-12: fail-open без записи неотличим от успеха.
 */
import type { Logger } from "../../logger/app-logger";

/** Снимок одного фонового шага (для диагностики и тестов). */
export interface DeferredBootTask {
  name: string;
  startedAt: number;
  settledAt?: number;
  /** Причина отказа; при успехе отсутствует. */
  error?: string;
}

/**
 * Реестр фоновых шагов старта. Один инстанс на `bootstrap()`; наружу виден
 * через `BootstrapResult.deferredBoot`, чтобы веб и тесты могли дождаться
 * завершения, не меняя порядок основного пути.
 */
export class DeferredBoot {
  private readonly tasks = new Map<string, DeferredBootTask>();
  private readonly pending = new Map<string, Promise<void>>();

  /**
   * Запускает шаг в фоне. Повторный `run` с тем же именем возвращает уже
   * существующий промис — шаг не дублируется (напр., при реconfigure).
   * @returns промис, который резолвится в любом случае; отказ записан в снимок.
   */
  run(name: string, work: Promise<unknown>, logger?: Logger): Promise<void> {
    const existing = this.pending.get(name);
    if (existing) return existing;

    const task: DeferredBootTask = { name, startedAt: Date.now() };
    this.tasks.set(name, task);
    // Только уже созданный промис: синхронный бросок внутри работы не может
    // миновать учёт и вылететь в вызывающего.
    const tracked = work.then(
      () => {
        task.settledAt = Date.now();
      },
      (err: unknown) => {
        task.error = err instanceof Error ? err.message : String(err);
        task.settledAt = Date.now();
        // Отказ не валит старт, но обязан оставить причину (INV-12).
        logger?.warn(`deferred boot step "${name}" failed: ${task.error}`);
      },
    );
    this.pending.set(name, tracked);
    return tracked;
  }

  /** Копии снимков всех запущенных шагов (в порядке запуска). */
  snapshot(): DeferredBootTask[] {
    return [...this.tasks.values()].map((task) => ({ ...task }));
  }

  /** Имена ещё не завершённых шагов. */
  pendingNames(): string[] {
    return this.snapshot().filter((task) => task.settledAt === undefined).map((task) => task.name);
  }

  /** Ждёт все шаги, зарегистрированные к моменту вызова. */
  all(): Promise<void> {
    return Promise.all([...this.pending.values()]).then(() => undefined);
  }
}
