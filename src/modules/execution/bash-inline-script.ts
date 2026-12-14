/**
 * Классификация inline-скриптов (`python -c`, `node -e`, `pwsh -Command`).
 *
 * Вынесено из `bash-mutation.ts` (правило 6): там остаётся shell-лексика, здесь —
 * только распознавание write-примитивов в теле скрипта. Нет примитива = чтение;
 * файловый скрипт без инспекции остаётся мутацией (fail-open).
 */

export const INTERPRETERS = new Set([
  "python",
  "python3",
  "node",
  "bun",
  "deno",
  "pwsh",
  "powershell",
  "ruby",
  "perl",
  "php",
]);

const INLINE_FLAGS = new Set(["-c", "-e", "--eval", "eval", "-command", "-r"]);

const SCRIPT_WRITE_RE =
  /(open\s*\([^)]*,\s*['"]?[wax]|\.write(?:_text|_bytes)?\s*\(|writeFile|appendFile|createWriteStream|unlink|rmdir|mkdir|rename|copyFile|shutil|os\.remove|os\.rename|Path\([^)]*\)\.write|Set-Content|Add-Content|Clear-Content|Out-File|New-Item|Remove-Item|Move-Item|Copy-Item|Rename-Item|>\s*[^=])/i;

export function isInterpreter(verb: string): boolean {
  return INTERPRETERS.has(verb);
}

/** Тело inline-скрипта после флага, или null если флага нет. */
export function inlineBody(tokens: string[]): string | null {
  for (let i = 1; i < tokens.length; i++) {
    const flag = tokens[i].toLowerCase();
    if (INLINE_FLAGS.has(flag)) return tokens.slice(i + 1).join(" ");
  }
  return null;
}

/** Есть ли в теле скрипта запись в файл. */
export function scriptWrites(body: string): boolean {
  return SCRIPT_WRITE_RE.test(body);
}
