import { describe, expect, it } from "vitest";
import { MISSING_CACHE_MAX, SessionListCache } from "../../src/modules/session/list-cache";

describe("SessionListCache: кеш отсутствующих мет", () => {
  it("ограничен MISSING_CACHE_MAX: вытесняется самый старый id", () => {
    const cache = new SessionListCache(1_000, 2);
    cache.markMissing("ses_a", 0);
    cache.markMissing("ses_b", 0);
    cache.markMissing("ses_c", 0);

    expect(cache.missingSince("ses_a", 0)).toBe(false);
    expect(cache.missingSince("ses_b", 0)).toBe(true);
    expect(cache.missingSince("ses_c", 0)).toBe(true);
  });

  it("дефолтный потолок не даёт карте расти от произвольных id", () => {
    const cache = new SessionListCache();
    for (let i = 0; i < MISSING_CACHE_MAX + 10; i++) cache.markMissing(`ses_${i}`, 1);
    expect(cache.missingSince(`ses_0`, 1)).toBe(false);
    expect(cache.missingSince(`ses_${MISSING_CACHE_MAX + 9}`, 1)).toBe(true);
  });

  it("очищает протухшие записи при записи (TTL)", () => {
    const cache = new SessionListCache(100, 10);
    cache.markMissing("ses_old", 0);
    cache.markMissing("ses_new", 100);

    expect(cache.missingSince("ses_old", 100)).toBe(false);
    expect(cache.missingSince("ses_new", 100)).toBe(true);
  });
});
