import { describe, it, expect } from "vitest";
import { MediaModule } from "../src/modules/media/module";

describe("MediaModule.setup", () => {
  it("returns without waiting for the initial media poll", async () => {
    let release: ((value: null) => void) | undefined;
    const gate = new Promise<null>((resolve) => {
      release = resolve;
    });
    const media = new MediaModule(60_000, () => true, {
      capture: false,
      readMedia: () => gate,
    });

    const started = performance.now();
    await media.setup();
    expect(performance.now() - started).toBeLessThan(100);

    media.teardown();
    release?.(null);
  });

  it("teardown cancels the deferred initial poll", async () => {
    let calls = 0;
    const media = new MediaModule(60_000, () => true, {
      capture: false,
      readMedia: async () => {
        calls++;
        return null;
      },
    });
    await media.setup();
    media.teardown();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(calls).toBe(0);
  });
});
