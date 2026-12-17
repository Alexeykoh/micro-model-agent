/**
 * Потоковый response-side редактор: держит хвост буфера, чтобы секрет,
 * разрезанный между чанками, не проскочил наружу. Токен-подобный хвост
 * (без разделителей) удерживается целиком до разделителя/flush.
 */
const HOLD_BACK = 256;
const MAX_TOKEN_HOLD = 8192;
const DELIMITER_RE = /[\s"'`<>()[\]{},;:|=]/;

export class StreamingRedactor {
  private buf = "";

  constructor(private readonly redact: (text: string) => string) {}

  /** Принять чанк; вернуть готовый к отправке безопасный префикс (может быть пустым). */
  push(chunk: string): string {
    if (!chunk) return "";
    this.buf += chunk;
    if (this.buf.length <= HOLD_BACK) return "";
    const cut = this.buf.length - HOLD_BACK;
    let safe = cut;
    while (safe > 0 && !DELIMITER_RE.test(this.buf[safe - 1] ?? "")) safe--;
    // Очень длинный токен без разделителей: не копим бесконечно.
    if (safe === 0 && cut > MAX_TOKEN_HOLD) safe = cut;
    if (safe === 0) return "";
    const emit = this.buf.slice(0, safe);
    this.buf = this.buf.slice(safe);
    return emit ? this.redact(emit) : "";
  }

  /** Закончились чанки — отдать остаток через редактор. */
  flush(): string {
    const rest = this.buf;
    this.buf = "";
    return rest ? this.redact(rest) : "";
  }
}
