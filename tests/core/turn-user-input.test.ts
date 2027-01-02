import { describe, expect, it, vi } from "vitest";
import { recordUserInput } from "../../src/core/agent/turn-user-input";
import { DEFAULTS } from "../../src/config/defaults";

function harness(allowImagesToExternal: boolean) {
  const contextManager = {
    getPendingImages: () => [
      { type: "image_url" as const, image_url: { url: "data:image/png;base64,abc" } },
    ],
    addMessage: vi.fn(),
  };
  const slog = {
    persistUserImages: vi.fn(() => [{ file: "x.png", mime: "image/png", bytes: 3 }]),
    logUser: vi.fn(),
    logDirective: vi.fn(),
  };
  const onMeta = vi.fn();
  const config = structuredClone(DEFAULTS);
  config.provider.active = "google-opencode-go";
  if (config.security?.dataPolicy) config.security.dataPolicy.allowImagesToExternal = allowImagesToExternal;
  return { contextManager, slog, onMeta, config };
}

describe("recordUserInput: image egress reminder in chat", () => {
  it("shows an explicit notice when images are allowed to external provider", () => {
    const h = harness(true);
    recordUserInput({
      contextManager: h.contextManager as never,
      config: h.config,
      slog: h.slog as never,
      input: "изучи картинку",
      onMeta: h.onMeta,
    });
    expect(h.contextManager.addMessage).toHaveBeenCalledWith({ role: "user", content: "изучи картинку" });
    expect(h.onMeta).toHaveBeenCalledTimes(1);
    const notice = String(h.onMeta.mock.calls[0]?.[0]);
    expect(notice).toContain("google-opencode-go");
    expect(notice).toContain("allowImagesToExternal=true");
    expect(h.slog.logDirective).toHaveBeenCalledWith("image_egress", notice);
  });

  it("shows a notice that external image is stripped when disabled", () => {
    const h = harness(false);
    recordUserInput({
      contextManager: h.contextManager as never,
      config: h.config,
      slog: h.slog as never,
      input: "изучи картинку",
      onMeta: h.onMeta,
    });
    const notice = String(h.onMeta.mock.calls[0]?.[0]);
    expect(notice).toContain("allowImagesToExternal=false");
  });

  it("adds the saved attachment path to context when attachmentDir is known", () => {
    const h = harness(true);
    recordUserInput({
      contextManager: h.contextManager as never,
      config: h.config,
      slog: h.slog as never,
      input: "изучи картинку",
      onMeta: h.onMeta,
      attachmentDir: "C:\\cfg\\sessions\\s1\\images",
    });
    const calls = h.contextManager.addMessage.mock.calls;
    const attachment = calls.map((c: any[]) => c[0]).find((m: any) => String(m.content).includes("<attachments>"));
    expect(attachment).toBeTruthy();
    expect(String(attachment.content)).toContain("C:\\cfg\\sessions\\s1\\images\\x.png");
    expect(String(attachment.content)).toContain("attach_image");
  });
});
