/**
 * Регресс: картинка без текста не должна считаться пустым сообщением.
 *
 * `parseMessageBody` разрешает `{text:"", images:[...]}`, но общая точка хода
 * `validatePost` отклоняла её как `empty` — изображение до раннера не доходило.
 * Дополнительно проверяем, что картинка выживает в режиме «в очередь».
 */
import { describe, expect, it } from "vitest";
import { createWebUiState } from "../src/modules/webui/state";
import { finishTurn, submitTurnFromHost } from "../src/modules/webui/session/turns";
import { parseMessageBody } from "../src/modules/webui/util";

const IMG = `data:image/png;base64,${"A".repeat(32)}`;

function fixture() {
  const s = createWebUiState();
  s.minPostIntervalMs = 0;
  const images: unknown[] = [];
  const started: string[] = [];
  const resolvers: Array<(v: unknown) => void> = [];
  s.sessionManager = {
    get: (id: string) => (id === "A" ? ({ id } as never) : null),
    getActive: () => "A",
    setActive: () => {},
    list: () => [],
    delete: () => {},
  } as never;
  s.pool.setFactory(
    (id: string) =>
      ({
        sessionId: id,
        agent: {
          run: (text: string) => {
            started.push(text);
            return new Promise<unknown>((resolve) => resolvers.push(resolve));
          },
          shutdown: () => {},
        },
        contextManager: {
          addPendingImage: (part: unknown) => images.push(part),
        },
        execModule: { getActivePlan: () => null },
      }) as never,
  );
  return { s, images, started, resolvers };
}

describe("image-only turn", () => {
  it("parseMessageBody accepts an image without text", () => {
    const parsed = parseMessageBody(JSON.stringify({ text: "", images: [IMG] }));
    expect(parsed).not.toHaveProperty("error");
  });

  it("submitTurnFromHost starts a turn and queues the image for the model", async () => {
    const { s, images, started } = fixture();
    const outcome = await submitTurnFromHost(s, "", { images: [IMG], sessionId: "A" });
    expect(outcome.ok).toBe(true);
    expect(started).toEqual([""]);
    expect(images).toEqual([{ type: "image_url", image_url: { url: IMG } }]);
  });

  it("keeps the image when the message is queued mid-turn", async () => {
    const { s, images, started, resolvers } = fixture();
    expect((await submitTurnFromHost(s, "first", { sessionId: "A" })).ok).toBe(true);

    const queued = await submitTurnFromHost(s, "", { images: [IMG], sessionId: "A" });
    expect(queued.ok).toBe(true);
    expect(queued.queued).toBe(1);
    expect(images).toHaveLength(0);

    resolvers.shift()?.({ success: true });
    finishTurn(s, "A");
    expect(started).toEqual(["first", ""]);
    expect(images).toEqual([{ type: "image_url", image_url: { url: IMG } }]);
  });
});
