/**
 * HKDF-SHA256 (RFC 5869) на `createHmac`: `crypto.hkdfSync` отсутствует в
 * старых рантаймах (Bun 1.0.x, нужен для legacy-сборки под macOS Catalina).
 */
import { createHmac } from "node:crypto";

export function hkdfSha256Sync(
  ikm: Buffer,
  salt: Buffer,
  info: Buffer,
  length: number,
): Buffer {
  const prk = createHmac("sha256", salt).update(ikm).digest();
  const blocks: Buffer[] = [];
  let prev: Buffer = Buffer.alloc(0);
  let counter = 1;
  let produced = 0;
  while (produced < length) {
    prev = createHmac("sha256", prk)
      .update(prev)
      .update(info)
      .update(Buffer.from([counter]))
      .digest();
    blocks.push(prev);
    produced += prev.length;
    counter++;
  }
  return Buffer.concat(blocks).subarray(0, length);
}
