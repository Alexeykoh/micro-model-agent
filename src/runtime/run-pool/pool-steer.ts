// Per-session steering inbox owned by RunPool, kept outside the 300-line pool file.
// The pool is the identity: a deleted/recreated pool gets a fresh inbox.
import type { RunPool } from "./run-pool";
import type { SteerPort } from "../../core/api/steer";
import { SteerInbox } from "./steer-inbox";

const inboxes = new WeakMap<RunPool, SteerInbox>();

function inbox(pool: RunPool): SteerInbox {
  let box = inboxes.get(pool);
  if (!box) {
    box = new SteerInbox();
    inboxes.set(pool, box);
  }
  return box;
}

/** Порт инбокса, привязанный к пулу (a к сессии — аргументами port). */
export function steerInbox(pool: RunPool): SteerPort {
  return inbox(pool);
}

/** Удалить все steering-сообщения сессии (удаление сессии/сброс пула). */
export function dropSteer(pool: RunPool, sessionId: string): void {
  inbox(pool).clear(sessionId);
}
