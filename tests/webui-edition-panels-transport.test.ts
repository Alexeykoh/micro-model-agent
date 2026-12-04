// Транспорт allowlist панелей: серверный резолвер edition → аддитивное поле
// `editionPanels` ответа `GET /api/config`. Без манифеста поле отсутствует,
// чтобы дефолтный путь остался байт-в-байт прежним.
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/config/defaults";
import { setActiveEditionSets, type EditionSets } from "../src/core/build/sets";
import { createWebUiState } from "../src/modules/webui/state";
import { doFetch, withServer } from "./helpers/webui-server";

function sets(panels: string[]): EditionSets {
  return {
    edition: "web-only",
    modules: [],
    tools: [],
    plugins: [],
    commands: [],
    panels,
    surfaces: ["web"],
  };
}

function configState() {
  const s = createWebUiState();
  s.config = structuredClone(DEFAULTS);
  return s;
}

afterEach(() => setActiveEditionSets(null));

describe("GET /api/config: edition panel allowlist", () => {
  it("omits the field when there is no active edition", async () => {
    setActiveEditionSets(null);
    await withServer(configState(), async (base) => {
      const res = await doFetch(`${base}/api/config`);
      expect(res.status).toBe(200);
      const body = (await res.json()) as Record<string, unknown>;
      expect(Object.keys(body).sort()).toEqual(["config", "registry", "version", "webToken"]);
      expect(Object.hasOwn(body, "editionPanels")).toBe(false);
    });
  });

  it("exposes the resolver's panel ids to the web client", async () => {
    setActiveEditionSets(sets(["general", "ui"]));
    await withServer(configState(), async (base) => {
      const res = await doFetch(`${base}/api/config`);
      const body = (await res.json()) as { editionPanels?: string[] };
      expect(body.editionPanels).toEqual(["general", "ui"]);
    });
  });

  it("sends an empty allowlist as-is so the UI fails closed", async () => {
    setActiveEditionSets(sets([]));
    await withServer(configState(), async (base) => {
      const res = await doFetch(`${base}/api/config`);
      const body = (await res.json()) as { editionPanels?: string[] };
      expect(body.editionPanels).toEqual([]);
    });
  });
});
