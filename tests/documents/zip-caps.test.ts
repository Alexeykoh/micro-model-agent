import { describe, expect, it } from "vitest";
import { readZip } from "../../src/modules/documents/handlers/zip";
import { buildZip } from "./fixtures-zip";

/** Ноль-сжимаемый «bomb»: маленький архив, огромный распакованный размер. */
function bomb(declared: number): Uint8Array {
  const zip = buildZip([{ name: "bomb.bin", data: "0".repeat(4096), deflate: true }]);
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  // Подменяем заявленный uncompressed size в central directory и local header.
  const eocd = zip.byteLength - 22;
  const cdOffset = view.getUint32(eocd + 16, true);
  view.setUint32(cdOffset + 24, declared, true);
  view.setUint32(0 + 22, declared, true);
  return zip;
}

describe("readZip: границы распаковки (zip-bomb)", () => {
  it("кап числа записей", () => {
    const zip = buildZip([
      { name: "a.txt", data: "a" },
      { name: "b.txt", data: "b" },
    ]);
    expect(() => readZip(zip, { maxEntries: 1 })).toThrow(/лимит/);
  });

  it("кап распакованного размера записи", () => {
    const zip = buildZip([{ name: "a.txt", data: "hello" }]);
    expect(() => readZip(zip, { maxEntryBytes: 3 })).toThrow(/лимит/);
  });

  it("кап суммарного распакованного размера", () => {
    const zip = buildZip([
      { name: "a.txt", data: "aaaa" },
      { name: "b.txt", data: "bbbb" },
    ]);
    expect(() => readZip(zip, { maxTotalBytes: 5 })).toThrow(/лимит/);
  });

  it("заявленный bomb-размер отсекается до распаковки", () => {
    const zip = bomb(64 * 1024 * 1024);
    expect(() => readZip(zip, { maxEntryBytes: 1024 })).toThrow(/лимит/);
  });

  it("дефолтные лимиты не ломают обычный архив", () => {
    const zip = readZip(buildZip([{ name: "a.txt", data: "hello" }]));
    expect(new TextDecoder().decode(zip.get("a.txt")!)).toBe("hello");
  });
});
