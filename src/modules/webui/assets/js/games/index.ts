// One registration point for all mascot games. Importing this module wires the
// registry; the menu then renders whatever is registered, in this order.
import { openGame as openFlight } from "./flight.js";
import { openGamesMenu } from "./menu.js";
import { registerGame } from "./registry.js";
import { openSlot } from "./slot/index.js";

registerGame({
  id: "flight",
  titleKey: "web.games.flight",
  hintKey: "web.games.flight_hint",
  icon: "bot",
  open: openFlight,
});

registerGame({
  id: "slot",
  titleKey: "web.games.slot",
  hintKey: "web.games.slot_hint",
  icon: "slot",
  open: openSlot,
});

export { openGamesMenu };
export { listGames } from "./registry.js";
