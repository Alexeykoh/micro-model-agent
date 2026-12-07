// Опциональный модуль детекции системной музыки. Не critical: недоступность
// источника — degraded, а не сбой харнесса.
import type { AgentModule } from "../types.js";
import { setMusicPlaying } from "../../core/api/music-state.js";
import { debounce, shouldEmit, type MediaSnapshot } from "./detector.js";
import { readOsMedia } from "./os-media.js";

export class MediaModule implements AgentModule {
  name = "media";
  private last: MediaSnapshot | null = null;
  private pending: MediaSnapshot | null = null;
  private lastMs = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(s: MediaSnapshot) => void>();

  constructor(
    private readonly pollMs: number,
    private readonly isEnabled: () => boolean = () => true,
  ) {}

  async setup(): Promise<void> {
    await this.poll();
    this.timer = setInterval(() => void this.poll(), this.pollMs);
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
    if (!this.isEnabled()) {
      setMusicPlaying(false);
      // Сбрасываем снимок, иначе после повторного включения первый опрос
      // покажется «неизменным» и оверлей не вернётся.
      this.last = null;
      this.pending = null;
      return;
    }
    const now = Date.now();
    const next = await readOsMedia();
    // Временная недоступность источника — не «музыка выключилась». Состояние
    // сохраняем, иначе оверлей мигает при каждом сбое опроса.
    if (next.source === "unavailable") return;
    const settled = debounce(next, this.pending, now, this.lastMs);
    this.pending = settled;
    if (!settled || !shouldEmit(settled, this.last)) return;
    this.pending = null;
    this.lastMs = now;
    this.last = settled;
    setMusicPlaying(settled.playing);
    for (const cb of this.listeners) cb(settled);
  }
}
