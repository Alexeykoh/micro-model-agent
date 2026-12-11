/**
 * Ограниченный построчный буфер MCP-транспортов.
 *
 * stdio и SSE копят неразобранный хвост между чанками; сервер, который льёт
 * данные без разделителя (или бесконечную строку), иначе съест память
 * процесса. Буфер сигналит `overflow`, а вызывающий сам решает, как оборвать
 * запрос/поток.
 */

/** Потолок неразобранного буфера MCP (2 MiB): больше — уже авария, не протокол. */
export const MCP_MAX_BUFFER_BYTES = 2 * 1024 * 1024;

/** Копит текст и отдаёт завершённые строки без последнего хвоста. */
export class CappedBuffer {
  private buf = "";
  private readonly max: number;

  constructor(max: number = MCP_MAX_BUFFER_BYTES) {
    this.max = max;
  }

  /** Длина неразобранного хвоста (в символах). */
  get length(): number {
    return this.buf.length;
  }

  /** Превышен ли потолок. */
  get overflow(): boolean {
    return this.buf.length > this.max;
  }

  /** Добавить чанк; вернуть завершённые строки, оставив частичную в буфере. */
  append(chunk: string): string[] {
    this.buf += chunk;
    const parts = this.buf.split("\n");
    this.buf = parts.pop() ?? "";
    return parts;
  }

  /** Сбросить неразобранный хвост. */
  reset(): void {
    this.buf = "";
  }
}
