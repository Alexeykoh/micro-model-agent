import { describe, it, expect, afterEach } from "vitest";
import { listenError } from "../src/modules/webui/listen-error";
import { setLocale } from "../src/i18n/index";

afterEach(() => setLocale("en"));

function busy(): Error & { code: string } {
  return Object.assign(new Error("Failed to start server. Is port 12345 in use?"), {
    code: "EADDRINUSE",
  });
}

describe("listenError", () => {
  it("names the port and suggests --port in English", () => {
    const err = listenError(busy(), "127.0.0.1", 12345);
    expect(err.message).toContain("12345");
    expect(err.message).toContain("already in use");
    expect(err.message).toContain("--port");
  });

  it("names the port and suggests --port in Russian", () => {
    setLocale("ru");
    const err = listenError(busy(), "127.0.0.1", 12345);
    expect(err.message).toContain("12345");
    expect(err.message).toContain("уже занят");
    expect(err.message).toContain("--port");
  });

  it("keeps other bind failures unchanged", () => {
    const err = Object.assign(new Error("permission denied"), { code: "EACCES" });
    expect(listenError(err, "0.0.0.0", 80)).toBe(err);
  });
});
