// The layouts. A layout names its slots (rectangles in video pixels), the C64 pane geometry, the places of caption and
// section title, and the zones in which `data-critical` elements must lie. The caption keeps one place per cut, and the
// C64 picture keeps one place per layout family (large for the games, left for the tool scenes).
//
// pane      { x, y, scale, crop: [x, y, w, h] (in the 384 x 272 recorded frame), border }
// section   the short title of a scene
// size      font sizes in px: caption, section, the content of the panel, and `code` and `label` of the technical layer

const rect = (x, y, w, h) => ({ x, y, w, h });

const FULL_SAFE = rect(48, 48, 1824, 984);
/** The section indicator lies above the safe area, in a strip of its own. */
const FULL_INDICATOR = rect(48, 16, 1824, 40);
const FULL_SIZE = { caption: 54, captionMin: 44, section: 48, prompt: 46, command: 34, program: 31, quote: 36, text: 40, code: 20, label: 22 };
const SHORT_SIZE = { caption: 64, captionMin: 48, section: 52, prompt: 52, command: 44, program: 39, quote: 44, text: 44 };

const FULL_CAPTION = rect(48, 938, 1824, 100);
const SHORT_CAPTION = rect(60, 966, 820, 180);

const full = (layout) => ({ size: FULL_SIZE, caption: FULL_CAPTION, zones: [FULL_SAFE, FULL_INDICATOR], ...layout });

/** The right column of the full cut: the rail, the primary panel and the layer for tinkerers. */
const COLUMN = { rail: rect(1232, 100, 640, 96), panel: rect(1232, 212, 640, 384), tech: rect(1232, 612, 640, 304) };

// The whole C64 picture with its border left, the right column beside it.
const split = full({
  size: { ...FULL_SIZE, code: 18, program: 28 },
  pane: { x: 48, y: 100, scale: 3, crop: [0, 0, 384, 272], border: true },
  slots: COLUMN,
});

// The C64 picture over the whole frame; a panel, if any, lies over it, and the gutter holds what is read from the game.
const bleed = full({
  pane: { x: 192, y: -4, scale: 4, crop: [0, 0, 384, 272], border: false },
  slots: { panel: rect(240, 64, 1440, 856), gutter: rect(1736, 150, 136, 620) },
});

// The wire view: the JSON-RPC message, the monitor frames and the C64, each below the name of its station.
const wire = full({
  size: { ...FULL_SIZE, code: 22, label: 24 },
  pane: { x: 1104, y: 176, scale: 2, crop: [0, 0, 384, 272], border: true },
  slots: {
    "head-rpc": rect(48, 94, 536, 62),
    "head-bm": rect(608, 94, 456, 62),
    "head-vice": rect(1104, 94, 768, 62),
    rpc: rect(48, 184, 520, 396),
    tech: rect(48, 596, 520, 324),
    bm: rect(608, 184, 456, 736),
    facts: rect(1104, 736, 768, 184),
  },
});

// The architecture diagram over the whole frame (ROUND2.md section 4a).
const flow = full({ slots: { diagram: rect(0, 0, 1920, 1080), panel: rect(240, 208, 1440, 640) } });

// Setting up: the reduced diagram on top, one panel in the middle and the technical layer below it (R2 B3).
const setup = full({
  size: { ...FULL_SIZE, command: 40, prompt: 36, code: 18 },
  slots: { diagram: rect(48, 96, 1824, 320), panel: rect(360, 430, 1200, 300), tech: rect(360, 744, 1200, 170) },
});

// A chapter card.
const chapter = full({ slots: { panel: FULL_SAFE } });

// The music chapter (R1, W3b): the left rectangle of the split scenes and one tall panel over the rail's place, in
// all three of its layouts, so that nothing jumps between its scenes.
const MUSIC_COLUMN = { panel: rect(1232, 100, 640, 496), tech: COLUMN.tech };

// The SIDWave text on the left, what it means on the right.
const score = full({ slots: { score: rect(48, 100, 1152, 816), ...MUSIC_COLUMN } });

// The conversion view, and in the round trip the player at the bottom right of the left rectangle.
const convert = full({
  pane: { x: 496, y: 452, scale: 2, crop: [16, 19, 352, 232], border: true },
  slots: MUSIC_COLUMN,
});

// The toolbox and conversion maps.
const map = full({ slots: { map: rect(48, 64, 1824, 860), panel: rect(1280, 120, 592, 760), tech: COLUMN.tech, rail: COLUMN.rail } });

// One content panel in the middle.
const card = full({
  size: { ...FULL_SIZE, command: 48 },
  slots: { panel: rect(240, 100, 1440, 820) },
});

// The C64 picture with the oscilloscope of its voices below it.
const scope = full({
  pane: { x: 272, y: 100, scale: 2, crop: [16, 19, 352, 232], border: true },
  slots: { scope: rect(48, 580, 1152, 336), ...MUSIC_COLUMN },
});

const title = full({ slots: { panel: FULL_SAFE } });

const PANE_ZONE = rect(12, 250, 1056, 696);
const SHORT_SECTION = rect(60, 140, 960, 90);
const SHORT_PANEL = rect(60, 1180, 820, 400);
const short = (layout) => ({ size: SHORT_SIZE, caption: SHORT_CAPTION, section: SHORT_SECTION, zones: [SHORT_SECTION, SHORT_CAPTION, SHORT_PANEL, PANE_ZONE], ...layout });

const stack = short({
  pane: { x: 12, y: 250, scale: 3, crop: [16, 19, 352, 232], border: false },
  slots: { panel: SHORT_PANEL },
});

// The end card of the Short has a taller panel.
const END_PANEL = rect(60, 1170, 960, 470);
const stackEnd = { ...stack, slots: { panel: END_PANEL }, zones: [SHORT_SECTION, SHORT_CAPTION, END_PANEL, PANE_ZONE] };

const cardV = short({ slots: { panel: rect(60, 320, 820, 600) } });

const scopeV = short({
  slots: { scope: PANE_ZONE, panel: SHORT_PANEL },
  scopes: {
    voices: [rect(12, 250, 1056, 224), rect(12, 486, 1056, 224), rect(12, 722, 1056, 224)],
    single: [rect(12, 340, 1056, 516)],
  },
});

const titleV = { size: SHORT_SIZE, slots: { panel: rect(60, 250, 960, 1300) }, zones: [rect(60, 250, 960, 1300)] };

export const layouts = { split, bleed, wire, flow, setup, chapter, score, convert, map, card, scope, title, stack, "stack-end": stackEnd, "card-v": cardV, "scope-v": scopeV, "title-v": titleV };

/** The slot `name` of `layout`; the pane and the overlay are not rectangles of the layout. */
export function slotName(layout, name) {
  if (name === "pane" || name === "overlay") return name;
  if (!layout.slots[name]) throw new Error(`the layout has no slot ${name}`);
  return name;
}
