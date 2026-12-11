// Опасные ФОРМЫ команды: то, что не ловится по имени команды.
// Вынесено из `command-validator.ts` — набор правил растёт, а валидатор не должен
// превращаться в список строковых констант.
import { classifyGitArgv, gitCommandName, parseGitShellCommand } from "../../tools/git-classes";

/** Прямые destructive-команды: их место — файловые тулы с named-path/approve. */
const SHELL_DESTRUCTIVE = new Set([
  "rm",
  "rmdir",
  "rd",
  "del",
  "erase",
  "unlink",
  "mv",
  "move",
  "ren",
  "rename",
  "remove-item",
  "move-item",
  "rename-item",
  "ri",
]);

/**
 * Причина блокировки прямой destructive-команды или `undefined`. Проверяется
 * независимо от `security.bash.enabled`: удаление файлов — always-on политика,
 * как protected paths.
 */
export function detectShellDestructive(command: string): string | undefined {
  return hasShellDestructive(command)
    ? "Destructive file operation is blocked in bash — use delete_file/move_file (named paths / approval)"
    : undefined;
}

/** Первый токен каждого сегмента (после env-присваиваний) — destructive? */
function hasShellDestructive(command: string): boolean {
  for (const segment of command.split(/\s*(?:&&|\|\||;|\||\r?\n)\s*/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    let i = 0;
    while (i < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[i])) i++;
    if (SHELL_DESTRUCTIVE.has(tokens[i]?.toLowerCase() ?? "")) return true;
  }
  return false;
}

/**
 * Возвращает причину блокировки или `undefined`, если форма безопасна.
 *
 * Каждая форма исполняет произвольный код или уничтожает данные в обход
 * чёрного списка команд (аудит §4.10/§4.11). git-формы проверяются единым
 * классификатором (INV-G1): destructive в `bash` запрещены outright — в туле
 * `git` те же формы проходят через `approve` (спека 2026-08-08-git-workflow §4).
 */
export function detectDangerousShape(command: string): string | undefined {
  const destructive = detectShellDestructive(command);
  if (destructive) return destructive;
  if (/\b(rmdir|rd|del|erase)\b[^|;&]*\/(s|S)\b/.test(command)) {
    return "Recursive delete is blocked";
  }
  for (const argv of parseGitShellCommand(command)) {
    if (classifyGitArgv(argv) === "destructive") {
      return `${gitCommandName(argv)} is blocked in bash — use the git tool with user approval`;
    }
  }
  if (/\bfind\b[^|;&]*-exec\b/.test(command)) {
    return "find -exec is blocked";
  }
  if (/\bxargs\b/.test(command)) {
    return "xargs is blocked";
  }
  if (/\bawk\b[^|;&]*\bsystem\s*\(/.test(command)) {
    return "awk system() is blocked";
  }
  return undefined;
}
