import { describe, it, expect } from "vitest";
import { isBrowserRequestAllowed } from "../../../src/modules/browser/request-policy";
import { DEFAULT_SECURITY_CONFIG } from "../../../src/config/security";

/**
 * SSRF покрывает ВСЕ запросы браузера (редиректы, subresources, клики), а не
 * только стартовый `goto` (аудит W2). `isUrlAllowedAsync` блокирует приватные
 * литералы без DNS.
 */
const net = DEFAULT_SECURITY_CONFIG.network;

describe("browser request policy (W2)", () => {
  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://10.0.0.5/admin",
    "http://127.0.0.1:8080/",
  ])("blocks a private redirect/subresource target %s", async (url) => {
    const check = await isBrowserRequestAllowed(url, net);
    expect(check.allowed).toBe(false);
  });

  it("blocks non-http(s) network schemes (file:, javascript:)", async () => {
    expect((await isBrowserRequestAllowed("file:///etc/passwd", net)).allowed).toBe(false);
    expect((await isBrowserRequestAllowed("javascript:alert(1)", net)).allowed).toBe(false);
  });

  it("allows offline inline subresources (data:, blob:, about:)", async () => {
    for (const url of [
      "data:image/png;base64,AAAA",
      "blob:https://example.com/123",
      "about:blank",
    ]) {
      expect((await isBrowserRequestAllowed(url, net)).allowed).toBe(true);
    }
  });

  it("allows a public https URL", async () => {
    expect((await isBrowserRequestAllowed("https://example.com/app.js", net)).allowed).toBe(true);
  });

  it("allows everything when the network policy is disabled", async () => {
    const off = { ...net, enabled: false };
    expect((await isBrowserRequestAllowed("http://127.0.0.1/", off)).allowed).toBe(true);
  });
});
