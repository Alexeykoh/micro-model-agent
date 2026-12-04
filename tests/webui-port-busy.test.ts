import { describe, it, expect } from "vitest";
import { createServer } from "node:http";
import { startServer } from "../src/modules/webui/server";
import { createWebUiState } from "../src/modules/webui/state";
import { MMA_ENV } from "../src/config/env";

const ASSETS = { html: "<h1>hi</h1>", css: "body{}", js: "//ok" };

describe("startServer: занятый порт", () => {
  it("rejects with a readable, localized reason naming the port", async () => {
    const blocker = createServer();
    await new Promise<void>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(0, "127.0.0.1", resolve);
    });
    const addr = blocker.address();
    const port = typeof addr === "object" && addr ? addr.port : 0;
    const prevPort = process.env[MMA_ENV.WEBUI_PORT];
    process.env[MMA_ENV.WEBUI_PORT] = String(port);
    try {
      const s = createWebUiState();
      s.host = "127.0.0.1";
      const failure = await startServer(ASSETS, s).then(
        () => null,
        (err: unknown) => err,
      );
      expect(failure).toBeInstanceOf(Error);
      const message = failure instanceof Error ? failure.message : "";
      expect(message).toContain(String(port));
      expect(message).toContain("already in use");
    } finally {
      if (prevPort === undefined) delete process.env[MMA_ENV.WEBUI_PORT];
      else process.env[MMA_ENV.WEBUI_PORT] = prevPort;
      blocker.close();
    }
  });
});
