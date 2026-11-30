// Registry for the small games reachable from the composer mascot. Each game
// is a module that declares its copy and an `open()` entry point; the menu only
// knows this contract, never a concrete game implementation.

export interface GameDefinition {
  /** Stable id used by the menu and by tests. */
  id: string;
  /** i18n key for the card title. */
  titleKey: string;
  /** i18n key for the short description under the title. */
  hintKey: string;
  /** Icon name from `icons.ts`. */
  icon: string;
  /** Opens (or focuses) the game's own modal. */
  open: () => void;
}

const games = new Map<string, GameDefinition>();

/** Registers a game once; re-registering an id keeps the first definition. */
export function registerGame(game: GameDefinition): void {
  if (!games.has(game.id)) games.set(game.id, game);
}

/** Registration order — the menu shows games in the order they registered. */
export function listGames(): GameDefinition[] {
  return [...games.values()];
}

export function getGame(id: string): GameDefinition | undefined {
  return games.get(id);
}
