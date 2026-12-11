/**
 * Файловое чтение/запись чекпоинта хода (durable state 2/4). Вынесено из
 * `store.ts` (попелка 300): атомарный write temp+rename, шифр при включённой
 * опции. Fail-open: битый/чужая версия → null.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, rmSync } from "fs";
import { join } from "path";
import { parseTurnCheckpoint, type TurnCheckpoint } from "./checkpoint";
import { readCause, type SessionRead } from "./read-status";
import type { SessionFileEncryptor } from "../security/session-encryption";

/** Путь чекпоинта в каталоге сессии. */
export function checkpointPathOf(sessionDir: string): string {
  return join(sessionDir, "checkpoint.json");
}

/** Атомарная запись чекпоинта (tmp + rename; mode 0600). */
export function saveCheckpointFile(
  sessionDir: string,
  checkpoint: TurnCheckpoint,
  encryptor: SessionFileEncryptor | null,
): void {
  mkdirSync(sessionDir, { recursive: true, mode: 0o700 });
  const target = checkpointPathOf(sessionDir);
  const content = JSON.stringify(checkpoint, null, 2);
  const body = encryptor?.isEnabled() ? encryptor.encryptFileContent(content) : content;
  const tmp = `${target}.${process.pid}.tmp`;
  writeFileSync(tmp, body, { encoding: "utf-8", mode: 0o600 });
  renameSync(tmp, target);
}

/**
 * Удаление чекпоинта хода. Чекпоинт описывает НЕЗАВЕРШЁННЫЙ ход (его читает
 * resume после краша) — на границе хода он больше не актуален: оставленный
 * файл восстанавливал бы счётчики прошлого хода (стрик молчания, лимит
 * итераций, duplicate-детектор) в следующий, и новый запрос пользователя
 * умирал на первом же пакете (ses_mwc2p7hh_…, 2026-11-11).
 */
export function deleteCheckpointFile(sessionDir: string): void {
  rmSync(checkpointPathOf(sessionDir), { force: true });
}

/**
 * Чтение чекпоинта с честным статусом: `missing` (файла нет — resume не нужен)
 * отличается от `unreadable` (файл есть, но битый/чужая версия/не расшифровался).
 * Раньше оба случая давали `null`.
 */
export function readCheckpointFile(
  sessionDir: string,
  encryptor: SessionFileEncryptor | null,
): SessionRead<TurnCheckpoint> {
  const path = checkpointPathOf(sessionDir);
  if (!existsSync(path)) return { status: "missing" };
  try {
    const raw = readFileSync(path, "utf-8");
    const content = encryptor?.isEnabled() ? encryptor.decryptFileContent(raw) : raw;
    const checkpoint = parseTurnCheckpoint(content);
    if (!checkpoint) return { status: "unreadable", cause: "invalid checkpoint shape or version" };
    return { status: "ok", value: checkpoint };
  } catch (err: unknown) {
    return { status: "unreadable", cause: readCause(err) };
  }
}

/** Чтение чекпоинта; нет/битая/чужая версия — null (совместимость). */
export function loadCheckpointFile(
  sessionDir: string,
  encryptor: SessionFileEncryptor | null,
): TurnCheckpoint | null {
  const read = readCheckpointFile(sessionDir, encryptor);
  return read.status === "ok" ? read.value : null;
}
