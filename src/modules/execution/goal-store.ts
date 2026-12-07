// Персистентная цель между пользовательскими ходами (H05).
// Лежит рядом с планом, per-session; не меняет формат плана и не трогает
// PlanStore (файл на 243 строки). Атомарная запись по образцу plan-store-io.
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { join } from "path";
import type { Logger } from "../../logger/app-logger";
import { projectMmaDir } from "../../config/paths";
import { errMsg } from "../../utils";

/** Цель: объект работы + критерии приёмки, которые проверяет поставщик улики. */
export interface Goal {
  id: string;
  text: string;
  criteria: string[];
  createdAt: string;
  baseDir?: string;
}

/** Хранилище целей: `.mma/plans/sessions/<sessionId>/goal.json`. */
export class GoalStore {
  private root: string;

  constructor(
    baseDir: string,
    private logger?: Logger,
  ) {
    this.root = join(projectMmaDir(baseDir), "plans", "sessions");
  }

  private path(sessionId: string): string {
    if (!/^[A-Za-z0-9_-]+$/.test(sessionId)) throw new Error(`invalid session id: ${sessionId}`);
    return join(this.root, sessionId, "goal.json");
  }

  /** Сохраняет цель; каталог создаётся заново, если агент его вынес (S15). */
  save(sessionId: string, goal: Goal): void {
    const path = this.path(sessionId);
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      mkdirSync(join(path, ".."), { recursive: true });
      writeFileSync(tmp, JSON.stringify(goal, null, 2), "utf-8");
      renameSync(tmp, path);
    } catch (e) {
      try {
        if (existsSync(tmp)) rmSync(tmp, { force: true });
      } catch {
        /* best-effort */
      }
      this.logger?.warn(`failed to persist goal to ${path}`, { error: errMsg(e) });
      throw e;
    }
  }

  /** Загружает цель сессии; битый/пустой файл — null (fail-open). */
  load(sessionId: string): Goal | null {
    const path = this.path(sessionId);
    if (!existsSync(path)) return null;
    try {
      const parsed: unknown = JSON.parse(readFileSync(path, "utf-8"));
      if (!parsed || typeof parsed !== "object") return null;
      const g = parsed as Partial<Goal>;
      if (typeof g.text !== "string" || !Array.isArray(g.criteria)) return null;
      return {
        id: typeof g.id === "string" ? g.id : "goal_legacy",
        text: g.text,
        criteria: g.criteria.filter((c): c is string => typeof c === "string"),
        createdAt: typeof g.createdAt === "string" ? g.createdAt : new Date().toISOString(),
        ...(typeof g.baseDir === "string" ? { baseDir: g.baseDir } : {}),
      };
    } catch {
      return null;
    }
  }

  /** Убирает цель сессии. Нет слота — no-op. */
  clear(sessionId: string): void {
    const path = this.path(sessionId);
    if (existsSync(path)) rmSync(path, { force: true });
  }
}
