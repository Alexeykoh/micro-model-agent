// Срез заметок памяти для пакета доказательств критика: те же хвосты,
// что агент видит в системном промпте. Без этого критик судит ответы
// из памяти вслепую (ses_mxkrw2u7: concern на restate заметки 2026-12-08).
/** Минимальный вид стора: нужно только чтение категории. */
export interface MemoryReader {
  read(name: string): string;
}

/** Категории памяти, попадающие в срез (порядок — как в системном блоке). */
const MEMORY_EXCERPT_FILES = ["errors", "conventions", "decisions", "facts"];

/** Записей на файл: те же 3 хвоста, что видит модель. */
const TAIL_PER_FILE = 3;

/** Жёсткий кап среза: тот же, что у системного блока памяти. */
const MAX_EXCERPT_CHARS = 1200;

/**
 * Ограниченный хвост append-only заметок памяти (`- ` строки, свежие снизу).
 * undefined — записей нет. Тот же текст, что в системном промпте агента,
 * поэтому дословный restate в ответе сверяется один в один.
 */
export function buildMemoryExcerpt(
  store: MemoryReader | undefined,
  maxChars = MAX_EXCERPT_CHARS,
): string | undefined {
  if (!store) return undefined;
  const sections: string[] = [];
  for (const name of MEMORY_EXCERPT_FILES) {
    let content = "";
    try {
      content = store.read(name).trim();
    } catch {
      continue;
    }
    if (!content) continue;
    const entries = content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.startsWith("- "))
      .slice(-TAIL_PER_FILE);
    if (entries.length === 0) continue;
    sections.push(`[Memory ${name}]:\n${entries.join("\n")}`);
  }
  if (sections.length === 0) return undefined;
  let joined = sections.join("\n\n");
  if (joined.length > maxChars) joined = `${joined.slice(0, maxChars)}\n…`;
  return joined;
}
