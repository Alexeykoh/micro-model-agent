// Начальное состояние «играет музыка» пишется в SSE-поток сразу при открытии,
// чтобы вкладка не ждала первого интервала опроса детектора.
import type { ServerResponse } from "node:http";
import type { MusicState } from "../../core/api/music-state.js";

export function writeNowPlayingGreeting(res: ServerResponse, music: MusicState): void {
  const payload = {
    type: "now_playing",
    ts: Date.now(),
    playing: music.playing,
    bpm: music.bpm,
    phaseMs: music.phaseMs,
    beatsPerBar: music.beatsPerBar,
    downbeatMs: music.downbeatMs,
    meterConfidence: music.meterConfidence,
    initial: true,
  };
  res.write(`event: now_playing\ndata: ${JSON.stringify(payload)}\n\n`);
}
