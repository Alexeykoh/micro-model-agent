// Pure rules for the virtual slot machine. No DOM, no storage, no Math.random
// default — callers pass an RNG so the payout math can be unit-tested.
// Classic three-reel, one-payline layout (Wikipedia: "Slot machine"): rare
// symbols pay more, repeated symbols on the strip make common ones frequent.

export type SymbolId = "mmart" | "seven" | "bell" | "diamond" | "cherry" | "lemon";

export const SYMBOLS: readonly SymbolId[] = ["mmart", "seven", "bell", "diamond", "cherry", "lemon"];

/** Multiplier applied to the bet when all three reels show the same symbol. */
export const PAYOUT: Record<SymbolId, number> = {
  mmart: 20,
  seven: 10,
  bell: 6,
  diamond: 4,
  cherry: 3,
  lemon: 2,
};

/** One physical reel strip; repeated entries are the symbol weights. */
export const REEL: readonly SymbolId[] = [
  "cherry", "lemon", "bell", "cherry", "diamond", "lemon",
  "seven", "cherry", "lemon", "bell", "cherry", "diamond",
  "lemon", "mmart", "cherry", "lemon",
];

/** Visual strip: three physical revolutions, so a spin can really roll. */
export const VISUAL_STRIP: readonly SymbolId[] = [...REEL, ...REEL, ...REEL];

/** Strip index whose symbol sits on the payline when reel `i` stops. */
export function visualTarget(i: number, symbol: SymbolId): number {
  return i * REEL.length + Math.max(0, REEL.indexOf(symbol));
}

export function stripAt(index: number): SymbolId {
  const n = VISUAL_STRIP.length;
  return VISUAL_STRIP[((index % n) + n) % n] as SymbolId;
}

export const START_BALANCE = 100;
export const MIN_BET = 1;
export const MAX_BET = 5;

export function clampBet(bet: number): number {
  return Math.max(MIN_BET, Math.min(MAX_BET, Math.floor(bet) || MIN_BET));
}

export function spinReels(rng: () => number): [SymbolId, SymbolId, SymbolId] {
  const pick = (): SymbolId => {
    const i = Math.min(REEL.length - 1, Math.max(0, Math.floor(rng() * REEL.length)));
    return REEL[i] as SymbolId;
  };
  return [pick(), pick(), pick()];
}

/** Multiplier for the current payline; 0 when the three symbols differ. */
export function multiplier(reels: readonly SymbolId[]): number {
  if (reels.length !== 3 || reels[0] !== reels[1] || reels[1] !== reels[2]) return 0;
  return PAYOUT[reels[0] as SymbolId] ?? 0;
}

export function payout(reels: readonly SymbolId[], bet: number): number {
  return multiplier(reels) * clampBet(bet);
}

export function canSpin(balance: number, bet: number): boolean {
  return balance >= clampBet(bet);
}

/** Removes the bet, adds the win. Never overdraws; never mutates inputs. */
export function applySpin(
  balance: number,
  bet: number,
  reels: readonly SymbolId[],
): { balance: number; win: number } {
  const cost = clampBet(bet);
  if (!canSpin(balance, bet)) return { balance, win: 0 };
  const win = payout(reels, cost);
  return { balance: balance - cost + win, win };
}
