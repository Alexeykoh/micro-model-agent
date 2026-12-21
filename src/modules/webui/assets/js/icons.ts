// Lucide icon table (MIT) for the web chrome. Split out of dom.ts so the
// element builders stay under the 300-line rule; dom.ts re-uses it via icon().
// Chat status glyphs (◇ ✓ ✗ ✦ ⟡ …) stay textual per docs/design/ui/STYLE.md.
export type IconSpec = Array<[string, Record<string, string | number>]>;
import { WEATHER_ICONS } from "./icons-weather.js";
export const ICONS: Record<string, IconSpec> = {
  shield: [
    [
      "path",
      {
        d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z",
      },
    ],
  ],
  plus: [["path", { d: "M5 12h14" }], ["path", { d: "M12 5v14" }]],
  user: [["path", { d: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" }], ["circle", { cx: 12, cy: 7, r: 4 }]],
  minus: [["path", { d: "M5 12h14" }]],
  undo: [
    ["path", { d: "M9 14 4 9l5-5" }],
    ["path", { d: "M4 9h10.5a5.5 5.5 0 0 1 5.5 5.5a5.5 5.5 0 0 1-5.5 5.5H11" }],
  ],
  "circle-alert": [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", { d: "M12 8v4" }],
    ["path", { d: "M12 16h.01" }],
  ],
  "triangle-alert": [
    ["path", { d: "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3" }],
    ["path", { d: "M12 9v4" }],
    ["path", { d: "M12 17h.01" }],
  ],
  menu: [
    ["line", { x1: 4, y1: 6, x2: 20, y2: 6 }],
    ["line", { x1: 4, y1: 12, x2: 20, y2: 12 }],
    ["line", { x1: 4, y1: 18, x2: 20, y2: 18 }],
  ],
  settings: [
    [
      "path",
      {
        d: "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
      },
    ],
    ["circle", { cx: 12, cy: 12, r: 3 }],
  ],
  // Context-aware settings shortcut in the sidebar tab strip. Deliberately not
  // `settings`: that gear belongs to the global topbar above.
  sliders: [
    ["line", { x1: 21, y1: 4, x2: 14, y2: 4 }],
    ["line", { x1: 10, y1: 4, x2: 3, y2: 4 }],
    ["line", { x1: 21, y1: 12, x2: 12, y2: 12 }],
    ["line", { x1: 8, y1: 12, x2: 3, y2: 12 }],
    ["line", { x1: 21, y1: 20, x2: 16, y2: 20 }],
    ["line", { x1: 12, y1: 20, x2: 3, y2: 20 }],
    ["line", { x1: 14, y1: 2, x2: 14, y2: 6 }],
    ["line", { x1: 8, y1: 10, x2: 8, y2: 14 }],
    ["line", { x1: 16, y1: 18, x2: 16, y2: 22 }],
  ],
  image: [
    ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2, ry: 2 }],
    ["circle", { cx: 9, cy: 9, r: 2 }],
    ["path", { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" }],
  ],
  x: [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]],
  trash: [
    ["path", { d: "M3 6h18" }],
    ["path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }],
    ["path", { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }],
    ["line", { x1: 10, y1: 11, x2: 10, y2: 17 }],
    ["line", { x1: 14, y1: 11, x2: 14, y2: 17 }],
  ],
  refresh: [
    ["path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }],
    ["path", { d: "M21 3v5h-5" }],
    ["path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }],
    ["path", { d: "M8 21H3v-5" }],
  ],
  "chevron-down": [["path", { d: "m6 9 6 6 6-6" }]],
  "chevron-left": [["path", { d: "m15 18-6-6 6-6" }]],
  "chevron-right": [["path", { d: "m9 18 6-6-6-6" }]],
  search: [
    ["circle", { cx: 11, cy: 11, r: 8 }],
    ["path", { d: "m21 21-4.3-4.3" }],
  ],
  "list-checks": [
    ["path", { d: "m3 17 2 2 4-4" }],
    ["path", { d: "m3 7 2 2 4-4" }],
    ["path", { d: "M13 6h8" }],
    ["path", { d: "M13 12h8" }],
    ["path", { d: "M13 18h8" }],
  ],
  "layout-grid": [
    ["rect", { width: 7, height: 7, x: 3, y: 3, rx: 1 }],
    ["rect", { width: 7, height: 7, x: 14, y: 3, rx: 1 }],
    ["rect", { width: 7, height: 7, x: 14, y: 14, rx: 1 }],
    ["rect", { width: 7, height: 7, x: 3, y: 14, rx: 1 }],
  ],
  code: [
    ["path", { d: "m16 18 6-6-6-6" }],
    ["path", { d: "m8 6-6 6 6 6" }],
  ],
  plug: [
    ["path", { d: "M12 22v-5" }],
    ["path", { d: "M9 8V2" }],
    ["path", { d: "M15 8V2" }],
    ["path", { d: "M18 8v5a6 6 0 0 1-12 0V8Z" }],
  ],
  activity: [
    [
      "path",
      {
        d: "M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2",
      },
    ],
  ],
  "arrow-up": [["path", { d: "M12 19V5" }], ["path", { d: "m5 12 7-7 7 7" }]],
  "arrow-left": [["path", { d: "M19 12H5" }], ["path", { d: "m12 19-7-7 7-7" }]],
  "arrow-right": [["path", { d: "M5 12h14" }], ["path", { d: "m12 5 7 7-7 7" }]],
  // Collapse/expand-all pair for the Files tree toolbar (mirrored chevrons).
  "chevrons-down-up": [
    ["path", { d: "m7 15 5 5 5-5" }],
    ["path", { d: "m7 9 5-5 5 5" }],
  ],
  "chevrons-up-down": [
    ["path", { d: "m7 9 5-5 5 5" }],
    ["path", { d: "m7 15 5 5 5-5" }],
  ],
  panel: [
    ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2, ry: 2 }],
    ["line", { x1: 15, y1: 3, x2: 15, y2: 21 }],
  ],
  "panel-left": [
    ["rect", { width: 18, height: 18, x: 3, y: 3, rx: 2, ry: 2 }],
    ["line", { x1: 9, y1: 3, x2: 9, y2: 21 }],
  ],
  square: [["rect", { width: 14, height: 14, x: 5, y: 5, rx: 2 }]],
  // Фоновые процессы: терминальный шеврон + строка ввода.
  terminal: [["path", { d: "m4 17 6-6-6-6" }], ["path", { d: "M12 19h8" }]],
  copy: [
    ["rect", { width: 14, height: 14, x: 8, y: 8, rx: 2, ry: 2 }],
    ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }],
  ],
  check: [["path", { d: "M20 6 9 17l-5-5" }]],
  "circle-check": [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", { d: "m9 12 2 2 4-4" }],
  ],
  "circle-x": [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", { d: "m15 9-6 6" }],
    ["path", { d: "m9 9 6 6" }],
  ],
  "circle-stop": [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["rect", { x: 9, y: 9, width: 6, height: 6, rx: 1 }],
  ],
  "loader-circle": [["path", { d: "M21 12a9 9 0 1 1-6.219-8.56" }]],
  info: [
    ["circle", { cx: 12, cy: 12, r: 10 }],
    ["path", { d: "M12 16v-4" }],
    ["path", { d: "M12 8h.01" }],
  ],
  "folder-tree": [
    ["path", { d: "M20 10a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-2.5a1 1 0 0 1-.8-.4l-.9-1.2A1 1 0 0 0 15 3h-2a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z" }],
    ["path", { d: "M20 21a1 1 0 0 0 1-1v-3a1 1 0 0 0-1-1h-2.9a1 1 0 0 1-.88-.55l-.42-.85a1 1 0 0 0-.9-.6H13a1 1 0 0 0-1 1v5a1 1 0 0 0 1 1Z" }],
    ["path", { d: "M3 5a2 2 0 0 1 2-2h3" }],
    ["path", { d: "M3 3v13a3 3 0 0 0 3 3h4" }],
  ],
  folder: [
    ["path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" }],
  ],
  // Ветка git для вкладки Changes: две точки на стволе + ответвление.
  "git-branch": [
    ["path", { d: "M6 3v12" }],
    ["circle", { cx: 18, cy: 6, r: 3 }],
    ["circle", { cx: 6, cy: 18, r: 3 }],
    ["path", { d: "M18 9a9 9 0 0 1-9 9" }],
  ],
  file: [
    ["path", { d: "M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" }],
    ["path", { d: "M14 2v4a2 2 0 0 0 2 2h4" }],
  ],
  // DLP marker: the value is withheld from this (external) client.
  lock: [
    ["rect", { width: 18, height: 11, x: 3, y: 11, rx: 2, ry: 2 }],
    ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }],
  ],
  paperclip: [
    ["path", { d: "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" }],
  ],
  // Прогоны субагентов — голова робота: читается как «агенты», а не как
  // аккаунт/мультипользовательский режим (прежний `users`).
  bot: [
    ["path", { d: "M12 8V4H8" }],
    ["rect", { width: 16, height: 12, x: 4, y: 8, rx: 2 }],
    ["path", { d: "M2 14h2" }],
    ["path", { d: "M20 14h2" }],
    ["path", { d: "M15 13v2" }],
    ["path", { d: "M9 13v2" }],
  ],
  // MCP-серверы — стойки/хосты.
  server: [
    ["rect", { width: 20, height: 8, x: 2, y: 2, rx: 2, ry: 2 }],
    ["rect", { width: 20, height: 8, x: 2, y: 14, rx: 2, ry: 2 }],
    ["line", { x1: 6, y1: 6, x2: 6.01, y2: 6 }],
    ["line", { x1: 6, y1: 18, x2: 6.01, y2: 18 }],
  ],
  // Лампа — бейдж фактической ступени рассуждений в шапке think-блока.
  bulb: [
    ["path",{d:"M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"}], ["path",{d:"M9 18h6"}], ["path",{d:"M10 22h4"}],
  ],
  // LSP "fix" affordance: a wrench reads as repair, not as another refresh.
  wrench: [
    ["path",{d:"M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76z"}],
  ],
  // Model capability chip (composer): vision / video / audio / pdf / tools / reasoning.
  eye: [
    ["path", { d: "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0" }],
    ["circle", { cx: "12", cy: "12", r: "3" }],
  ],
  video: [
    ["path", { d: "m16 13 5.223 3.482a.5.5 0 0 0 .777-.416V7.87a.5.5 0 0 0-.752-.432L16 10.5" }],
    ["rect", { x: 2, y: 6, width: 14, height: 12, rx: 2 }],
  ],
  "audio-lines": [
    ["path", { d: "M2 10v3" }],
    ["path", { d: "M6 6v11" }],
    ["path", { d: "M10 3v18" }],
    ["path", { d: "M14 8v7" }],
    ["path", { d: "M18 5v13" }],
    ["path", { d: "M22 10v3" }],
  ],
  "file-text": [
    ["path", { d: "M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" }],
    ["path", { d: "M14 2v5a1 1 0 0 0 1 1h5" }],
    ["path", { d: "M10 9H8" }],
    ["path", { d: "M16 13H8" }],
    ["path", { d: "M16 17H8" }],
  ],
  brain: [
    ["path", { d: "M12 5a3 3 0 1 0-5.997.125 4 4 0 0 0-2.526 5.77 4 4 0 0 0 .556 6.588A4 4 0 1 0 12 18Z" }],
    ["path", { d: "M12 5a3 3 0 1 1 5.997.125 4 4 0 0 1 2.526 5.77 4 4 0 0 1-.556 6.588A4 4 0 1 1 12 18Z" }],
    ["path", { d: "M15 13a4.5 4.5 0 0 1-3-4 4.5 4.5 0 0 1-3 4" }],
    ["path", { d: "M17.599 6.5a3 3 0 0 0 .399-1.375" }],
    ["path", { d: "M6.003 5.125A3 3 0 0 0 6.401 6.5" }],
    ["path", { d: "M3.477 10.896a4 4 0 0 1 .585-.396" }],
    ["path", { d: "M19.938 10.5a4 4 0 0 1 .585.396" }],
    ["path", { d: "M6 18a4 4 0 0 1-1.967-.516" }],
    ["path", { d: "M19.967 17.484A4 4 0 0 1 18 18" }],
  ],
  // Lucide `biceps-flexed` — индикатор загруженных скиллов (композер).
  "biceps-flexed": [
    ["path", { d: "M12.409 13.017A5 5 0 0 1 22 15c0 3.866-4 7-9 7-4.077 0-8.153-.82-10.371-2.462-.426-.316-.631-.832-.62-1.362C2.118 12.723 2.627 2 10 2a3 3 0 0 1 3 3 2 2 0 0 1-2 2c-1.105 0-1.64-.444-2-1" }],
    ["path", { d: "M15 14a5 5 0 0 0-7.584 2" }],
    ["path", { d: "M9.964 6.825C8.019 7.977 9.5 13 8 15" }],
  ],
  // Files toolbar: collapse-all shrinks, expand-all grows (distinct glyphs,
  // unlike the mirrored chevrons they replace).
  "minimize-2": [
    ["path",{d:"m14 10 7-7"}], ["path",{d:"M20 10h-6V4"}],
    ["path",{d:"m3 21 7-7"}], ["path",{d:"M4 14h6v6"}],
  ],
  "maximize-2": [
    ["path",{d:"m14 10 7-7"}], ["path",{d:"M20 4h-6v6"}],
    ["path",{d:"m3 21 7-7"}], ["path",{d:"M4 20h6v-6"}],
  ],
  // Compact composer: context window size.
  ruler: [
    ["path", { d: "M21.3 15.3a2.4 2.4 0 0 1 0 3.4l-2.6 2.6a2.4 2.4 0 0 1-3.4 0L2.4 8.4a2.4 2.4 0 0 1 0-3.4l2.6-2.6a2.4 2.4 0 0 1 3.4 0z" }],
    ["path", { d: "m14.5 5.5 4 4" }],
    ["path", { d: "m11.5 8.5 4 4" }],
    ["path", { d: "m8.5 11.5 4 4" }],
    ["path", { d: "m5.5 14.5 4 4" }],
  ],
  // Mascot games: the picker and the virtual slot machine.
  gamepad: [
    ["path", { d: "M6 8h12a4 4 0 0 1 4 4v2a3 3 0 0 1-5.4 1.8L15 14H9l-1.6 1.8A3 3 0 0 1 2 14v-2a4 4 0 0 1 4-4Z" }],
    ["path", { d: "M7 11v3" }],
    ["path", { d: "M5.5 12.5h3" }],
    ["path", { d: "M16 12h.01" }],
    ["path", { d: "M18 14h.01" }],
  ],
  slot: [
    ["rect", { x: 3, y: 6, width: 17, height: 13, rx: 2 }],
    ["path", { d: "M20 10h2" }],
    ["path", { d: "M22 6v9" }],
    ["path", { d: "M8 12h.01" }],
    ["path", { d: "M12 12h.01" }],
    ["path", { d: "M16 12h.01" }],
  ],
  match3: [
    ["rect", { x: 3, y: 3, width: 5, height: 5, rx: 1 }],
    ["rect", { x: 9.5, y: 3, width: 5, height: 5, rx: 1 }],
    ["rect", { x: 16, y: 3, width: 5, height: 5, rx: 1 }],
    ["path", { d: "M3 12h5M9.5 12h5M16 12h5" }],
    ["path", { d: "M3 18h5M9.5 18h5M16 18h5" }],
  ],
  ...WEATHER_ICONS,
};
