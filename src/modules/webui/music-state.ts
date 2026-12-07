// Последнее известное состояние системной музыки для SSE-приветствия.
let playing = false;

export function setMusicPlaying(next: boolean): void {
  playing = next;
}

export function getMusicPlaying(): boolean {
  return playing;
}
