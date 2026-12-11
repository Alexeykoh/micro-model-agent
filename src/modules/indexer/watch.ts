// Дебаунс-вотчер индексатора: подписка на изменения ФС и пересборка.
//
// Вынесен из `module.ts` (правило 6 AGENTS): lifecycle вотчера — отдельный шов
// от сборки индекса и его представления.

import { causeOf } from "../../logger/diagnose";
import type { Logger } from "../../logger/app-logger";
import type { Indexer } from "./walker";

/** Дебаунс между событием ФС и пересборкой индекса. */
const REBUILD_DEBOUNCE_MS = 2000;

/**
 * Подписка на изменения файлов с дебаунсом перестройки (best-effort).
 * `onSettled` зовётся после отреагировавшей пересборки (или её ошибки) —
 * веб-вкладка Files по нему перечитывает раскрытые папки.
 */
export class IndexWatch {
  /** Вотчер активен (для сайдбара). */
  active = false;

  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly indexer: Indexer,
    private readonly rebuild: () => Promise<unknown>,
    private readonly logger?: Pick<Logger, "warn">,
    /** Тестовый шов: дебаунс в мс. */
    private readonly debounceMs = REBUILD_DEBOUNCE_MS,
  ) {}

  start(onSettled?: () => void): void {
    this.stop();
    try {
      this.indexer.watch((_event, filename) => {
        if (!filename) return;
        if (this.timer) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
          void this.rebuild()
            .catch((err: unknown) => {
              // Best-effort не значит «молча»: ручной refresh работает, но
              // автопересборка могла отваливаться на каждом изменении.
              this.logger?.warn("index watcher rebuild failed", {
                operation: "indexer.watch.rebuild",
                cause: causeOf(err),
              });
            })
            .finally(() => onSettled?.());
        }, this.debounceMs);
      });
      this.active = true;
    } catch (err: unknown) {
      // Вотчинг best-effort; ручной refresh всё равно работает.
      this.logger?.warn("index watcher unavailable", {
        operation: "indexer.watch.start",
        cause: causeOf(err),
      });
    }
  }

  stop(): void {
    this.active = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.indexer.unwatch();
  }
}
