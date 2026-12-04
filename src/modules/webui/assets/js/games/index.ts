// One registration point for all mascot games. Importing this module wires the
// registry; the menu then renders whatever is registered, in this order.
import { openGame as openFlight } from "./flight.js";
import { openMatch3 } from "./match3/index.js";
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

registerGame({
  id: "match3",
  titleKey: "web.games.match3",
  hintKey: "web.games.match3_hint",
  icon: "match3",
  open: openMatch3,
});

export { openGamesMenu };
export { listGames } from "./registry.js";
