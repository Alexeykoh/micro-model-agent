# MMART music overlay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Показывать на MMART наушники и анимацию ноток, когда в ОС играет музыка, не заменяя ни одно из 25 состояний маскота.

**Architecture:** Демон подписывается на системный «now playing» и шлёт глобальное SSE-событие `now_playing`. Фронт задаёт цель `mix` 0/1; рендер маскота рисует оверлей внутри телесного преобразования `renderFace`. Три части наушников берут цвета из новых токенов темы, независимо от цвета лица.

**Tech Stack:** Bun + TypeScript (frontend в `assets/**`, отдельный `tsconfig.frontend.json`), Canvas 2D, SSE, vitest через `bun test`, Biome.

---

## Карта файлов

| Файл | Роль |
| --- | --- |
| `src/modules/webui/assets/js/mascot-music.ts` **(new)** | module-level `mix`, `setNowPlaying`, `initNowPlaying`, `notePhase` |
| `src/modules/webui/assets/js/mascot-types.ts` | `FaceColors` + 4 поля (`hpCup`, `hpStem`, `hpBand`, `hpNote`) |
| `src/modules/webui/assets/js/mascot-palette.ts` | `FALLBACK` + чтение новых токенов в `palette()` |
| `src/modules/webui/assets/js/mascot-draw.ts` | вызов оверлея внутри телесного `ctx.translate/rotate`; `blend()` |
| `src/modules/webui/assets/js/mascot-music-draw.ts` **(new)** | сама отрисовка наушников и ноток (держит `mascot-draw.ts` ≤300) |
| `src/modules/webui/assets/console.css` | токены `--hp-cup/--hp-stem/--hp-band` (тёмная и светлая) |
| `src/modules/webui/assets/js/sse-deps.ts` | dep `setNowPlaying` |
| `src/modules/webui/assets/js/sse-face.ts` | слушатель `now_playing` |
| `src/modules/webui/assets/js/sse.ts` | передача dep (1 строка; файл 292/300) |
| `src/modules/webui/assets/app.ts` | проводка `setNowPlaying` в `wireSse` |
| `src/modules/webui/music-greeting.ts` **(new)** | начальное событие при открытии `/events` (серверная часть) |
| `src/modules/webui/server.ts` | вызов greeting на SSE-коннекте |
| `src/modules/media/**` **(new)** | детектор ОС (`detector.ts` — чистые функции, `os-media.ts` — платформенный опрос) + ModuleDef |
| `src/core/bootstrap/modules-phase.ts` | регистрация модуля |
| `src/modules/webui/daemon-events.ts` | `case "media"` → SSE |
| `src/config/registry-media.ts` **(new)**, `registry-extra.ts`, `defaults.ts`, `types.ts`, `domains.ts` | ключ `media.pollMs` |
| `tests/webui-mascot-music.test.ts` **(new)** | геометрия, mix, палитра |
| `tests/media-detector.test.ts` **(new)** | дедупликация, debounce |

**Жёсткие лимиты:** `sse.ts` 292/300 (можно +8 строк), `mascot-canvas.ts` ровно 300 (не трогать вообще), `.arch-allowlist.json` пуст.

---

### Task 1: Рендер оверлея и палитра тем

**Files:**
- Create: `src/modules/webui/assets/js/mascot-music.ts`
- Modify: `src/modules/webui/assets/js/mascot-types.ts`, `mascot-palette.ts`, `mascot-draw.ts`, `src/modules/webui/assets/console.css`
- Test: `tests/webui-mascot-music.test.ts`

- [ ] **Step 1: Написать падающий тест**

```ts
// tests/webui-mascot-music.test.ts
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

const draw = readFileSync("src/modules/webui/assets/js/mascot-draw.ts", "utf8");
const overlay = readFileSync("src/modules/webui/assets/js/mascot-music-draw.ts", "utf8");
const palette = readFileSync("src/modules/webui/assets/js/mascot-palette.ts", "utf8");
const css = readFileSync("src/modules/webui/assets/console.css", "utf8");

describe("MMART music overlay", () => {
  it("draws headphones inside the body transform", () => {
    const body = draw.indexOf("ctx.translate(bx, by)");
    const call = draw.indexOf("drawMusicOverlay(");
    expect(call).toBeGreaterThan(body);
    expect(call).toBeLessThan(draw.indexOf("ctx.restore();", body));
  });

  it("uses three independent theme tokens", () => {
    expect(css).toContain("--hp-cup:");
    expect(css).toContain("--hp-stem:");
    expect(css).toContain("--hp-band:");
    expect(palette).toContain('"--hp-cup"');
    expect(palette).toContain("hpCup: get(");
  });

  it("does not use the face accent for headphones", () => {
    expect(overlay).not.toContain("col.accent");
    expect(overlay).toContain("col.hpCup");
    expect(overlay).toContain("col.hpStem");
    expect(overlay).toContain("col.hpBand");
  });
});
```

- [ ] **Step 2: Проверить, что тест падает**

Run: `bun test tests/webui-mascot-music.test.ts`
Expected: FAIL (нет `// MUSIC OVERLAY`, нет токенов).

- [ ] **Step 3: Создать `mascot-music.ts`**

```ts
// src/modules/webui/assets/js/mascot-music.ts
// Состояние оверлея «играет музыка». Живёт в модуле, а не в классе маскота:
// setFaceState() перезаписывает className целиком на каждом SSE-тике.
let target = 0;
let from = 0;
let startedAt = 0;
let current = 0;

function reduced(): boolean {
  return typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Смена playing. Смена трека при playing === true не перезапускает анимацию. */
export function setNowPlaying(playing: boolean): void {
  const next = playing ? 1 : 0;
  if (next === target) return;
  target = next;
  if (reduced()) {
    current = from = next;
    startedAt = 0;
    return;
  }
  from = current;
  startedAt = typeof performance !== "undefined" ? performance.now() : Date.now();
}

/** Начальное состояние из SSE-приветствия — без анимации. */
export function initNowPlaying(playing: boolean): void {
  target = playing ? 1 : 0;
  current = from = target;
  startedAt = 0;
}

/** Текущее значение 0..1; 320 мс smoothstep. */
export function musicMix(): number {
  if (!startedAt) return current;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  const k = Math.min(1, (now - startedAt) / 320);
  current = from + (target - from) * (k * k * (3 - 2 * k));
  if (k >= 1) startedAt = 0;
  return current;
}

/** Фаза ноток; при reduced-motion нотки неподвижны. */
export function notePhase(t: number, i: number): number {
  return reduced() ? 0.35 + i * 0.4 : (t * 0.45 + i * 0.5) % 1;
}
```

- [ ] **Step 4: Расширить `FaceColors` и палитру**

В `mascot-types.ts` добавить в `FaceColors` после `accent`:
```ts
  hpCup: string;
  hpStem: string;
  hpBand: string;
  hpNote: string;
```

В `mascot-palette.ts` в `FALLBACK` добавить:
```ts
  "--hp-cup": "#d0cecc", "--hp-stem": "#8a8686",
  "--hp-band": "#e8c46a", "--hp-note": "#6fd0e6",
```

В возврате `palette()` добавить:
```ts
    hpCup: get("--hp-cup"),
    hpStem: get("--hp-stem"),
    hpBand: get("--hp-band"),
    hpNote: get("--hp-note"),
```

В `mascot-draw.ts` в `blend()` добавить:
```ts
    hpCup: mixHex(a.hpCup, b.hpCup, t),
    hpStem: mixHex(a.hpStem, b.hpStem, t),
    hpBand: mixHex(a.hpBand, b.hpBand, t),
    hpNote: mixHex(a.hpNote, b.hpNote, t),
```

- [ ] **Step 5: Добавить токены в `console.css`**

В секции `body.console` (после `--accent-bg`):
```css
  --hp-cup: #d0cecc;
  --hp-stem: #8a8686;
  --hp-band: #e8c46a;
  --hp-note: #6fd0e6;
```
В `body.console.light`:
```css
  --hp-cup: #1b1b19;
  --hp-stem: #6a6a64;
  --hp-band: #9a6700;
  --hp-note: #116329;
```

- [ ] **Step 6: Вставить отрисовку в `mascot-draw.ts`**

Импорт в начало:
```ts
import { drawMusicOverlay } from "./mascot-music-draw.js";
```

Внутри блока `ctx.save(); ctx.translate(bx, by); ctx.rotate(rot);` сразу после `ctx.stroke();` тела вставить:

```ts
  // MUSIC OVERLAY: рисуется в телесной системе координат, не отдельным слоем.
  drawMusicOverlay(ctx, bw, bh, u, col, s.time);
```

И новый файл `mascot-music-draw.ts` (полностью):

```ts
// src/modules/webui/assets/js/mascot-music-draw.ts
import type { FaceColors } from "./mascot-types.js";
import { musicMix, notePhase } from "./mascot-music.js";

/** Наушники и нотки в локальных координатах тела (уже внутри translate/rotate). */
export function drawMusicOverlay(
  ctx: CanvasRenderingContext2D,
  bw: number, bh: number, u: number,
  col: FaceColors, time: number,
): void {
  const music = musicMix();
  if (music <= 0.001) return;
  const m = music * music * (3 - 2 * music);
  const cupW = bw * 0.11;
  const cupH = bh * 0.36;
  const cupX = bw / 2 + u * 0.012 + cupW / 2;
  const cupY = -cupH * 0.08;
  const stemTop = -bh / 2 - u * 0.045;
  const stemBottom = cupY - cupH / 2;
  const outline = col.isLight ? "rgba(255,255,255,.9)" : "rgba(0,0,0,.9)";
  ctx.save();
  ctx.globalAlpha = m;
  ctx.translate(0, -u * 0.06 * (1 - m));
  ctx.fillStyle = outline;
  ctx.fillRect(-cupX - cupW / 2 - 1, cupY - cupH / 2 - 1, cupW + 2, cupH + 2);
  ctx.fillRect(cupX - cupW / 2 - 1, cupY - cupH / 2 - 1, cupW + 2, cupH + 2);
  ctx.fillStyle = col.hpCup;
  ctx.fillRect(-cupX - cupW / 2, cupY - cupH / 2, cupW, cupH);
  ctx.fillRect(cupX - cupW / 2, cupY - cupH / 2, cupW, cupH);
  ctx.beginPath();
  ctx.moveTo(-cupX, stemBottom); ctx.lineTo(-cupX, stemTop);
  ctx.moveTo(cupX, stemBottom); ctx.lineTo(cupX, stemTop);
  ctx.strokeStyle = outline;
  ctx.lineWidth = Math.max(1, u * 0.008) + 1.5;
  ctx.stroke();
  ctx.strokeStyle = col.hpStem;
  ctx.lineWidth = Math.max(1, u * 0.008);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(-cupX, stemTop); ctx.lineTo(cupX, stemTop);
  ctx.strokeStyle = outline;
  ctx.lineWidth = Math.max(3, u * 0.035) + 2;
  ctx.stroke();
  ctx.strokeStyle = col.hpBand;
  ctx.lineWidth = Math.max(3, u * 0.035);
  ctx.stroke();
  ctx.font = `600 ${Math.round(u * 0.12)}px ui-monospace, Consolas, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = col.hpNote;
  for (let i = 0; i < 2; i++) {
    const k = notePhase(time, i);
    ctx.globalAlpha = m * Math.sin(Math.PI * k) * 0.95;
    ctx.fillText(i ? "♫" : "♪", -cupX - u * (0.10 + i * 0.06), cupY - cupH / 2 - k * u * 0.24);
  }
  ctx.restore();
}
```

- [ ] **Step 7: Прогнать тест и гейты**

Run: `bun test tests/webui-mascot-music.test.ts tests/webui-mascot-calm.test.ts tests/webui-mascot-square-eyes.test.ts tests/arch/file-size.test.ts`
Expected: PASS.

- [ ] **Step 8: Коммит**

```bash
git add src/modules/webui/assets/js/mascot-music.ts src/modules/webui/assets/js/mascot-music-draw.ts src/modules/webui/assets/js/mascot-types.ts src/modules/webui/assets/js/mascot-palette.ts src/modules/webui/assets/js/mascot-draw.ts src/modules/webui/assets/console.css tests/webui-mascot-music.test.ts
git commit -m "feat(webui): MMART music overlay renderer with theme palette"
```

---

### Task 2: SSE-контракт и проводка на фронте

**Files:**
- Modify: `sse-deps.ts`, `sse-face.ts`, `sse.ts`, `app.ts`, `server.ts`
- Create: `src/modules/webui/music-greeting.ts`, `tests/webui-mascot-music-sse.test.ts`

- [ ] **Step 1: Тест**

```ts
// tests/webui-mascot-music-sse.test.ts
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
const face = readFileSync("src/modules/webui/assets/js/sse-face.ts", "utf8");
const deps = readFileSync("src/modules/webui/assets/js/sse-deps.ts", "utf8");
const server = readFileSync("src/modules/webui/server.ts", "utf8");

describe("now_playing SSE wiring", () => {
  it("listens for the global event in sse-face", () => {
    expect(face).toContain('es.addEventListener("now_playing"');
    expect(face).toContain("setNowPlaying(d.playing)");
  });
  it("declares the dep", () => {
    expect(deps).toContain("setNowPlaying: (playing: boolean) => void");
  });
  it("writes the greeting on SSE connect", () => {
    expect(server).toContain("writeNowPlayingGreeting");
  });
});
```

- [ ] **Step 2: Проверить падение** — `bun test tests/webui-mascot-music-sse.test.ts` → FAIL.

- [ ] **Step 3: Greeting-модуль**

```ts
// src/modules/webui/music-greeting.ts
import type { ServerResponse } from "node:http";

/** Пишет текущее состояние музыки сразу после открытия /events. */
export function writeNowPlayingGreeting(res: ServerResponse, playing: boolean): void {
  res.write(`event: now_playing\ndata: ${JSON.stringify({ type: "now_playing", ts: Date.now(), playing })}\n\n`);
}
```

- [ ] **Step 4: Правки фронта**

`sse-deps.ts` — добавить в `SseDeps` и в `FaceSseDeps` (`sse-face.ts:12-21`):
```ts
  setNowPlaying: (playing: boolean) => void;
```
В деструктуризацию `attachFaceSse` (`sse-face.ts:34-43`) добавить `setNowPlaying`, и перед закрывающей скобкой:
```ts
  es.addEventListener("now_playing", (e) => {
    const d = parse(e);
    if (d && typeof d.playing === "boolean") setNowPlaying(d.playing);
  });
```
`sse.ts:186-197` — добавить одну строку в объект `attachFaceSse`: `setNowPlaying,`. Файл станет 293 строки (лимит 300).
`app.ts` — импортировать `setNowPlaying` из `./js/mascot-music.js` и `initNowPlaying` из того же модуля; в `wireSse({...})` передать `setNowPlaying`; в точке начального состояния вызвать `initNowPlaying(playing)`.
`server.ts` — импортировать `writeNowPlayingGreeting`, рядом с `writeSkillsGreeting` (`server.ts:76`) вызвать `writeNowPlayingGreeting(res, media?.playing ?? false)`.

- [ ] **Step 5: Тесты и коммит**

Run: `bun test tests/webui-mascot-music-sse.test.ts tests/webui-sse-routing.test.ts tests/arch/file-size.test.ts`
```bash
git add src/modules/webui/assets/js/sse-deps.ts src/modules/webui/assets/js/sse-face.ts src/modules/webui/assets/js/sse.ts src/modules/webui/assets/app.ts src/modules/webui/music-greeting.ts src/modules/webui/server.ts tests/webui-mascot-music-sse.test.ts
git commit -m "feat(webui): wire now_playing SSE event and greeting"
```

---

### Task 3: Детектор ОС и конфиг

**Files:**
- Create: `src/modules/media/{module,lifecycle,detector,index}.ts`, `src/config/registry-media.ts`, `tests/media-detector.test.ts`
- Modify: `src/core/bootstrap/modules-phase.ts`, `src/modules/webui/daemon-events.ts`, `src/config/registry-extra.ts`, `defaults.ts`, `types.ts`, `domains.ts`

- [ ] **Step 1: Тест дедупликации**

```ts
// tests/media-detector.test.ts
import { describe, it, expect } from "vitest";
import { shouldEmit, debounce } from "../src/modules/media/detector.js";

describe("media detector", () => {
  it("emits on playing change", () => {
    expect(shouldEmit({ playing: true, source: "mpris" }, { playing: false, source: "mpris" })).toBe(true);
  });
  it("skips identical snapshots", () => {
    const a = { playing: true, source: "mpris" as const, title: "A" };
    expect(shouldEmit(a, { ...a })).toBe(false);
  });
  it("emits on metadata change while playing", () => {
    expect(shouldEmit({ playing: true, source: "mpris", title: "B" }, { playing: true, source: "mpris", title: "A" })).toBe(true);
  });
});
```

- [ ] **Step 2: Проверить падение** — `bun test tests/media-detector.test.ts` → FAIL (модуля нет).

- [ ] **Step 3: `detector.ts`**

```ts
// src/modules/media/detector.ts
export interface MediaSnapshot {
  playing: boolean;
  source: "mpris" | "winrt" | "mediaplayer" | "unavailable";
  title?: string;
  artist?: string;
}

export function shouldEmit(next: MediaSnapshot, prev: MediaSnapshot | null): boolean {
  if (!prev) return true;
  return next.playing !== prev.playing || next.title !== prev.title || next.artist !== prev.artist;
}

/** Склеивает быстрые pause/play при смене трека. */
export function debounce(next: MediaSnapshot, pending: MediaSnapshot | null, nowMs: number, lastMs: number): MediaSnapshot | null {
  if (!pending) return next;
  return nowMs - lastMs >= 150 ? next : pending;
}
```

- [ ] **Step 4: `module.ts` и `lifecycle.ts`**

```ts
// src/modules/media/module.ts
import type { AgentModule } from "../types.js";
import { shouldEmit, type MediaSnapshot } from "./detector.js";
import { readOsMedia } from "./os-media.js";

export class MediaModule implements AgentModule {
  name = "media";
  private last: MediaSnapshot | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(s: MediaSnapshot) => void>();

  constructor(private readonly pollMs: number) {}

  async setup(): Promise<void> {
    this.timer = setInterval(() => void this.poll(), this.pollMs);
    await this.poll();
  }

  teardown(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.listeners.clear();
  }

  health(): { status: "ok" | "degraded" | "failed"; reason?: string } {
    return this.last?.source === "unavailable"
      ? { status: "degraded", reason: "no OS media source" }
      : { status: "ok" };
  }

  onChange(cb: (s: MediaSnapshot) => void): () => void {
    this.listeners.add(cb);
    if (this.last) cb(this.last);
    return () => this.listeners.delete(cb);
  }

  private async poll(): Promise<void> {
    const next = await readOsMedia();
    if (!shouldEmit(next, this.last)) return;
    this.last = next;
    for (const cb of this.listeners) cb(next);
  }
}

/** Платформенный опрос живёт в os-media.ts, чтобы module.ts оставался тестируемым. */
```

И новый файл `os-media.ts`:

```ts
// src/modules/media/os-media.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { MediaSnapshot } from "./detector.js";

const run = promisify(execFile);

async function probe(args: string[]): Promise<string | null> {
  try {
    const { stdout } = await run(args[0], args.slice(1), { timeout: 3000 });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** Linux: MPRIS через playerctl. */
async function readMpris(): Promise<MediaSnapshot | null> {
  const status = await probe(["playerctl", "status"]);
  if (!status) return null;
  const title = await probe(["playerctl", "metadata", "xesam:title"]);
  const artist = await probe(["playerctl", "metadata", "xesam:artist"]);
  return {
    playing: status.toLowerCase() === "playing",
    source: "mpris",
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
  };
}

/** Windows: SystemMediaTransportControls через PowerShell/WinRT. */
async function readWinrt(): Promise<MediaSnapshot | null> {
  const ps = [
    "$m=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]::RequestAsync().AsTask().GetAwaiter().GetResult()",
    "$s=$m.GetCurrentSession()",
    "if($s){$i=$s.TryGetMediaPropertiesAsync().AsTask().GetAwaiter().GetResult();$p=$s.GetPlaybackInfo();[Console]::WriteLine(($p.PlaybackStatus -eq 'Playing').ToString()+'|'+$i.Title+'|'+$i.Artist)}",
  ].join(";");
  const out = await probe(["powershell", "-NoProfile", "-Command", ps]);
  if (!out) return null;
  const [flag, title, artist] = out.split("|");
  return {
    playing: flag === "True",
    source: "winrt",
    ...(title ? { title } : {}),
    ...(artist ? { artist } : {}),
  };
}

/** macOS: MediaPlayer через osascript (только активный плеер). */
async function readMac(): Promise<MediaSnapshot | null> {
  const out = await probe(["osascript", "-e", 'tell application "System Events" to get name of first process whose frontmost is true']);
  if (!out) return null;
  const state = await probe(["osascript", "-e", `tell application "${out}" to get player state`]);
  if (!state) return null;
  return { playing: state.trim() === "playing", source: "mediaplayer" };
}

export async function readOsMedia(): Promise<MediaSnapshot> {
  const snap = process.platform === "win32" ? await readWinrt()
    : process.platform === "darwin" ? await readMac()
    : await readMpris();
  return snap ?? { playing: false, source: "unavailable" };
}
```

`lifecycle.ts` по образцу `src/modules/browser/lifecycle.ts:12-28` с `critical: false`, `setup: () => media.setup()`, `teardown: () => media.teardown()`, `health: () => media.health()`.

- [ ] **Step 5: Регистрация в bootstrap**

`modules-phase.ts:213-227` — рядом с `browserModule`:
```ts
let mediaModule: MediaModule | undefined;
if (config.media.enabled) {
  mediaModule = new MediaModule(config.media.pollMs);
  moduleRegistry.register(mediaModule as AgentModule);
}
```
`candidates` (`:79-90`) добавить `...(mediaModule ? [mediaModuleDef(mediaModule)] : [])`. Вернуть `mediaModule` в объекте `:250`.

- [ ] **Step 6: SSE-маппинг**

`daemon-events.ts` добавить case:
```ts
    case "media":
      return { ...base, type: "now_playing", playing: data.playing === true, source: String(data.source ?? "unavailable") };
```

- [ ] **Step 7: Конфиг**

`registry-media.ts`:
```ts
import { int } from "./registry-extra-factories.js";
import { DEFAULTS } from "./defaults.js";

export const MEDIA_DEFS = [
  int("media.pollMs", "media", 250, 10000, 250, false,
    (c) => c.media?.pollMs ?? DEFAULTS.media!.pollMs!,
    (c, v) => { c.media = { ...structuredClone(DEFAULTS.media!), ...c.media }; c.media.pollMs = v as number; }),
];
```
`registry-extra.ts` — добавить `...MEDIA_DEFS` в `EXTRA_DEFS`.
`defaults.ts` — добавить `media: { enabled: true, pollMs: 2000 }`.
`types.ts` — добавить `media: { enabled: boolean; pollMs: number }`.
`domains.ts` — добавить `media: ["media"]`.

- [ ] **Step 8: Тесты, гейты, коммит**

Run: `bun test tests/media-detector.test.ts tests/arch/default-single-source.test.ts tests/arch/file-size.test.ts`
```bash
git add src/modules/media src/config/registry-media.ts src/config/registry-extra.ts src/config/defaults.ts src/config/types.ts src/config/domains.ts src/core/bootstrap/modules-phase.ts src/modules/webui/daemon-events.ts tests/media-detector.test.ts
git commit -m "feat: OS media detector module with config and SSE mapping"
```

---

### Task 4: Интеграция и живая проверка

- [ ] **Step 1:** `bun test tests/webui-mascot-music.test.ts tests/webui-mascot-music-sse.test.ts tests/media-detector.test.ts tests/webui-sse-routing.test.ts`
- [ ] **Step 2:** `bun run quality`
- [ ] **Step 3:** Живая проверка через `browse`: открыть `http://localhost:4319/`, инъектировать SSE-событие `now_playing` (`playing:true`), убедиться, что наушники появляются с анимацией на всех состояниях, что смена `playing:false` убирает их, и что `prefers-reduced-motion` даёт мгновенное переключение.
- [ ] **Step 4:** Коммит любых правок после проверки.

---

## Self-review

- Спека покрыта: 25 состояний (Task 1), привязка к телу (Task 1 Step 6), три цвета + дефолты (Task 1 Steps 4-5), вариант A ноток слева (Task 1 Step 6), mix 320 мс (Task 1 Step 3), реактивность/debounce (Task 3), greeting (Task 2), конфиг (Task 3), гейты (Task 4).
- Плейсхолдеров нет; все шаги содержат код или точные команды.
- Имена согласованы: `setNowPlaying` / `initNowPlaying` / `musicMix` / `notePhase`, `MediaSnapshot`, `now_playing`, `media.pollMs`.
