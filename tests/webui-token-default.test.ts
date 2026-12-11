/**
 * Политика токена `mma web`: loopback без явного токена — tokenless,
 * non-loopback или явный токен — auth. Токен никогда не попадает в URL.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createWebUiState, ensureWebToken, generateWebToken } from "../src/modules/webui/state";
import { isLoopbackBind, needsAuthToken } from "../src/modules/webui/auth";

afterEach(() => {
  delete process.env.MMA_WEBUI_TOKEN;
  delete process.env.MMA_WEBUI_HOST;
});

describe("web token policy", () => {
  it("generates a long random token, different each call", () => {
    const a = generateWebToken();
    const b = generateWebToken();
    expect(a.length).toBeGreaterThanOrEqual(32);
    expect(a).not.toBe(b);
    expect(a).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it("treats every loopback spelling as tokenless", () => {
    for (const host of ["127.0.0.1", "localhost", "::1", "[::1]"]) {
      expect(isLoopbackBind(host)).toBe(true);
      expect(needsAuthToken(host)).toBe(false);
    }
    expect(isLoopbackBind("0.0.0.0")).toBe(false);
    expect(needsAuthToken("0.0.0.0")).toBe(true);
  });

  it("needs a token for an explicit token even on loopback", () => {
    expect(needsAuthToken("127.0.0.1", "s3cret")).toBe(true);
  });

  it("createWebUiState generates no token on loopback", () => {
    delete process.env.MMA_WEBUI_TOKEN;
    delete process.env.MMA_WEBUI_HOST;
    expect(createWebUiState().token).toBeNull();
  });

  it("createWebUiState uses an explicit token as-is", () => {
    process.env.MMA_WEBUI_TOKEN = "explicit-token";
    expect(createWebUiState().token).toBe("explicit-token");
  });

  it("createWebUiState generates and prints a token for WEBUI_TOKEN=auto on loopback", () => {
    process.env.MMA_WEBUI_TOKEN = "auto";
    delete process.env.MMA_WEBUI_HOST;
    const token = createWebUiState().token;
    expect(token).toBeTruthy();
    expect(token).toMatch(/^[A-Za-z0-9_-]{32,}$/);
  });

  it("ensureWebToken turns the literal auto into a random token", () => {
    const s = { host: "127.0.0.1", token: "auto" };
    ensureWebToken(s);
    expect(s.token).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    expect(s.token).not.toBe("auto");
  });

  it("createWebUiState generates a token for a non-loopback bind", () => {
    process.env.MMA_WEBUI_HOST = "0.0.0.0";
    delete process.env.MMA_WEBUI_TOKEN;
    const token = createWebUiState().token;
    expect(token).toBeTruthy();
    expect(token).toMatch(/^[A-Za-z0-9_-]{32,}$/);
  });
});
