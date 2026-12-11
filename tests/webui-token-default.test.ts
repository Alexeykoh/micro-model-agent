/**
 * `mma web` без явного `--token` получает случайный токен, а CLI печатает URL
 * с `?token=`. Проверяем генератор и сборку URL без подъёма процесса.
 */
import { describe, expect, it } from "vitest";
import { generateWebToken } from "../src/modules/webui/state";
import { urlWithToken } from "../src/cli/web-command";

describe("default web token", () => {
  it("generates a long random token, different each call", () => {
    const a = generateWebToken();
    const b = generateWebToken();
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("puts the token into the printed URL", () => {
    const url = urlWithToken("http://127.0.0.1:7333", "s3cret");
    expect(url).toBe("http://127.0.0.1:7333/?token=s3cret");
  });

  it("keeps a tokenless URL unchanged", () => {
    expect(urlWithToken("http://127.0.0.1:7333", null)).toBe("http://127.0.0.1:7333");
  });
});
