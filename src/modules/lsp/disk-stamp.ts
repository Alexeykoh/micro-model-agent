// Отпечаток файла на диске для обнаружения внешних правок открытого документа.
import { statSync } from "fs";
import { uriToPath } from "./uri";

/** `mtimeMs:size`; undefined — файла нет или URI не file-схемы. */
export function diskStampOf(uri: string): string | undefined {
  try {
    const info = statSync(uriToPath(uri));
    return `${info.mtimeMs}:${info.size}`;
  } catch {
    return undefined;
  }
}
