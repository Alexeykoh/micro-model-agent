/** Описание bash-тула по платформе: Windows-факты не должны утекать на POSIX. */

const BASE_DESCRIPTION =
  "Execute a shell command and return its output (tests, build, git, ops). " +
  "Long commands auto-background with a pid — follow with process tools (`enable_tools shell` if hidden); " +
  "prefer one blocking wait over polling or sleeping (never use ping/timeout/sleep as a delay). " +
  "Set background=true up front for servers, watchers and installs.";

const WINDOWS_NOTES =
  "Windows: shell is cmd.exe — PowerShell cmdlets (Write-Host, Get-Content) and bash heredocs do NOT work; " +
  "use read_file/write_file. Prefer one plain command per tool call. When the shell security policy is on, " +
  "operators (| > >> ; &&) are blocked — split the command, pass workdir=, or use write_file.";

/**
 * Описание bash-тула под платформу.
 * @param platformName платформа (`process.platform`); POSIX не получает cmd.exe-текст.
 */
export function buildBashDescription(platformName: NodeJS.Platform = process.platform): string {
  return platformName === "win32"
    ? `${BASE_DESCRIPTION}\n\n${WINDOWS_NOTES}`
    : BASE_DESCRIPTION;
}
