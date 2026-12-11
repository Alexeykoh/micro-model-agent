/**
 * Пути файлов контекста (`contextBudget.notesPath`). Вынесено из bootstrap
 * `context-factory`, чтобы тул `context` (playbook) считал тот же путь, что и
 * durable леджер, — одна формула, без дублирования containment-логики.
 */
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

/** Дефолт леджера — внутри `.mma/` (gitignored), не в корне репозитория. */
export const DEFAULT_NOTES = ".mma/NOTES.md";

/**
 * Приводит `notesPath` к абсолютному пути, гарантированно лежащему внутри
 * `baseDir` (стиль containment — `modules/artifacts/store.ts`). Выход за корень
 * (`..`, абсолютный путь вне) отвергается с фолбэком на `<baseDir>/.mma/NOTES.md`.
 */
export function containedNotesPath(baseDir: string, notesPath: string): string {
  const root = resolve(baseDir);
  const abs = resolve(root, notesPath);
  const rel = relative(root, abs);
  const inside = rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
  return inside ? abs : join(root, DEFAULT_NOTES);
}

/** Файл playbook — рядом с леджером, в том же каталоге `.mma`. */
export function playbookPath(baseDir: string, notesPath: string | undefined): string {
  return join(dirname(containedNotesPath(baseDir, notesPath ?? DEFAULT_NOTES)), "playbook.json");
}
