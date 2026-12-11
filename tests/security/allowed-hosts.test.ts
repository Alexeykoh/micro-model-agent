// Пин-локальных хостов для веб-тулов (спека 2026-11-10).
//
// `security.network.allowedHosts` снимает только SSRF-блок (приватный литерал
// и DNS-резолв в приватный адрес). Схемы, deniedDomains и allowedDomains
// остаются авторитетными; checkOutboundUrl пин-лист не читает.
import { describe, expect, it } from "vitest";
import { DEFAULT_SECURITY_CONFIG } from "../../src/config/security";
import {
  BlockedRedirectError,
  fetchValidated,
  isUrlAllowed,
  isUrlAllowedAsync,
} from "../../src/modules/security/network-validator";
import { checkBrowserUrl } from "../../src/modules/browser/url-policy";
import { checkOutboundUrl } from "../../src/modules/security/outbound-policy";
import type { NetworkSecurityConfig } from "../../src/config/types";

const base = DEFAULT_SECURITY_CONFIG.network;

function net(extra: Partial<NetworkSecurityConfig> = {}): NetworkSecurityConfig {
  return { ...base, ...extra };
}

const privateResolver = async () => [{ address: "192.168.1.5" }];

describe("allowedHosts pin-list", () => {
  it("defaults to empty and keeps private hosts blocked", async () => {
    expect(DEFAULT_SECURITY_CONFIG.network.allowedHosts).toEqual([]);
    expect(isUrlAllowed("http://192.168.1.5/", net()).allowed).toBe(false);
    expect((await isUrlAllowedAsync("http://b4390:4200/", net(), privateResolver)).allowed).toBe(false);
  });

  it("allows a pinned LAN host (literal and DNS-resolved)", async () => {
    const cfg = net({ allowedHosts: ["B4390"] });
    expect(isUrlAllowed("http://b4390:4200/", cfg).allowed).toBe(true);
    expect((await isUrlAllowedAsync("http://B4390:4200/", cfg, privateResolver)).allowed).toBe(true);
    expect(isUrlAllowed("http://192.168.1.5/", net({ allowedHosts: ["192.168.1.5"] })).allowed).toBe(true);
  });

  it("wildcard matches subdomains but not the apex", async () => {
    const cfg = net({ allowedHosts: ["*.example.com"] });
    expect((await isUrlAllowedAsync("http://foo.example.com/", cfg, privateResolver)).allowed).toBe(true);
    expect((await isUrlAllowedAsync("http://a.b.example.com/", cfg, privateResolver)).allowed).toBe(true);
    expect((await isUrlAllowedAsync("http://example.com/", cfg, privateResolver)).allowed).toBe(false);
  });

  it("does not bypass deniedDomains, allowedDomains or scheme checks", () => {
    const denied = net({ allowedHosts: ["evil.example"], deniedDomains: ["evil.example"] });
    expect(isUrlAllowed("http://evil.example/", denied).allowed).toBe(false);

    const allow = net({ allowedHosts: ["b4390"], allowedDomains: ["example.com"] });
    expect(isUrlAllowed("http://b4390/", allow).allowed).toBe(false);

    const scheme = net({ allowedHosts: ["b4390"] });
    expect(isUrlAllowed("file:///etc/passwd", scheme).allowed).toBe(false);
  });

  it("reaches the browser url-policy", async () => {
    const off = await checkBrowserUrl("http://192.168.1.5:4200/", net());
    expect(off.ok).toBe(false);
    const on = await checkBrowserUrl("http://192.168.1.5:4200/", net({ allowedHosts: ["192.168.1.5"] }));
    expect(on).toEqual({ ok: true, url: "http://192.168.1.5:4200/" });
  });

  it("blocks a redirect from a pinned host to a non-pinned private host", async () => {
    const cfg = net({ allowedHosts: ["b4390"] });
    const fetchImpl = (async () =>
      new Response(null, { status: 302, headers: { location: "http://192.168.1.9/" } })) as unknown as typeof fetch;
    await expect(fetchValidated("http://b4390:4200/", cfg, {}, fetchImpl, privateResolver))
      .rejects.toBeInstanceOf(BlockedRedirectError);
  });

  it("does not extend to the framework outbound policy", () => {
    const cfg = net({ allowedHosts: ["192.168.1.5"] });
    expect(
      checkOutboundUrl("http://192.168.1.5:9200/hook", "module:service", {
        operation: "service.callback",
        networkConfig: cfg,
      }).allowed,
    ).toBe(false);
  });
});
