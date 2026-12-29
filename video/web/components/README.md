# Renderer components

For scenes in `video/timeline.yaml`. Check a change with:

```
node video/render.mjs --stills 10,50,90 --check [--scene S07] [--guides]
node video/render.mjs --check                      # all segments, audit of every 5th frame
```

Without `--data`, `render.mjs` writes provisional `timeline.<cut>.json`, `facts.json` and `palette.json` to
`video/.cache/render/data`. `--stand-ins game=hello` replaces a shot that is not recorded with a marked still.
`renderSegments`, `renderStills` and `renderNamedStill` are exported for the pipeline.

## Component contract

`{ name, slot, render(ctx, beat, t) }`, registered in `index.js`. `t` is the number of frames since `beat.at`.
`render` returns an element, an array of elements, nothing, or `{ nodes, after }` (`after()` runs once everything is
in the page; use it to measure). It may be async. It must depend only on its arguments: no clock, timer, random
number, CSS animation or state kept between frames.

`ctx`: `cut`, `width`, `height`, `layout`, `rect` (the slot), `scene`, `frame`, `facts`, `stage`,
`shot(name)` (`{ base, info, trace }`), `message(ref)` (see `findMessage` in `../lib/trace.js`), `loadImage(url)`.

Helpers: `../lib/wav.js`, `../lib/dom.js` (`h`, `svg`, `richText` for the glyphs the fonts lack), `wipe` in `agent.js`,
`../lib/ease.js`, `../lib/trace.js`, `../lib/bm.js`, `../lib/json.js`, `../lib/clip.js`.

Mark elements that `--check` must test: `data-fit` (no overflow), `data-critical` (inside the layout's zones).
`data-moving` exempts an element in transit. A quote or step carries `data-seq` (its trace line). A `canvas` needs a
`data-key` that identifies its picture: the renderer reuses the previous screenshot when the page's key is unchanged.

## Beats

Common fields: `at` (per cut), `do`, `slot` (overrides the component's slot), `keep: true` (stack below the earlier
beats of the slot instead of replacing them), `until` (scene frame, same for both cuts), `focus: false` (the beat does
not take the focus). Other fields are the same in both cuts: write one beat per cut when they differ. A `shot` used by
a beat must be listed in the scene's `shots`.

A `ref` is `{ shot, call }` or `{ shot, method }`, with `part: request` (default) or `response`.

The latest `c64`, `scope` or panel beat has the focus; the pseudo beat `{ do: focus, on: pane }` moves it without
changing the clip. What does not have the focus is drawn at 35 % and a picture or oscilloscope stands still.

`payoff: true` marks the confirming panel of a payoff (full cut). From that beat until its `until`, or the scene end,
the C64 picture and that panel are at 100 %, other panels are dimmed, the beam flashes in `--ok` for 12 frames and an
outline pulses around the picture for 20. `ctx.payoff` is the frame at which it started. `opacity` on a beat without a
slot rectangle (the `c64` picture) sets its strength.

A diagram scene's data-critical labels must not overlap at rest (check 10, layout `flow`); give a moving group
`data-moving`.

| Component | Slot | Fields |
| --- | --- | --- |
| `c64` | pane | `clip` { shot, `mark` or `from: "boss+100"`, `skip`, `frames`, `loop` } |
| `scope` | scope | `source` (`stems` of an `audio-render` shot, or `recording`), `shot`, `label`; the lanes are `layout.scopes` |
| `toolbox` | overlay | the toolbox map and its tour: `agent`, `machine` (frame part), `ref` (knowledge query), `zones` [{ `name`, `color`, `stations` [{ `tool`, `picture` }] }]; operations and badges come from `facts.toolOps` |
| `title` | panel | `name`, `text`, `delay` (frames before the text appears) |
| `prompt` | panel | `text`, `label` (default "example prompt") |
| `command` | panel | `text` |
| `chips` | panel | `items`, `every` |
| `program` | panel | `ref`, `fix` (ref of the corrected call) |
| `quote` | panel | `ref`, `title`, `show` (strings that must occur in the recorded message), `lane` |
| `steps` | panel | `ref`, `every`, `steps` [{ name, start?, after?, text }] (monitor commands of the call) |
| `end-panel` | panel | `lines` [{ text, mono, size, muted, color }] |
| `blank` | panel | empties its slot |
| `pane-tag` | overlay | `ref` (a response with `cpu: "stopped"`), `text` |

Every text needs the reading time that `../../lib/reading.mjs` checks.

## Layouts (`../layouts/index.js`)

Full: `title`, `split`, `bleed`, `wire`, `flow`, `chapter`, `score`, `convert`, `map`, `card`, `scope`. Short: `title-v`, `stack`, `card-v`, `scope-v`. A layout has `size`,
`pane`, `slots`, `caption`, `section`, `zones` and, for the oscilloscope, `scopes` (lane rectangles). A caption shrinks
until it has at most two lines. A scene's `section` is its short title.

## The full cut (SPEC.md section 7.5)

Panels, captions and scene transitions of the full cut move as `app.js` and `wipe` define: 15-frame entrances,
10-frame exits before a replacement, 10-frame crossfades, and 12 and 15 frames around a card. The Short is unchanged.
A beat in the `tech` slot names its frame with `header`; everything in it only fades. `secondary: true` exempts a beat
from the reading time. Beats of one slot replace each other, also in `overlay`: use `keep: true` to show two.

| Component | Slot | Fields |
| --- | --- | --- |
| `chapter-card` | overlay | `why`, `preview` (a `c64` clip, shown on the right; title and number come from the scene) |
| `overview` | overlay | `rows`, `targets`, `vice` { shot, mark }, `from`, `tiles`, `fly` |
| `rail` | rail | `stations` [{ title, sub }], `active`, `pulses` [{ at, hop, back, color }], `flash` { at, color } |
| `agent-window`, `bridge-beam`, `sweep` | overlay | the hook and the end screen (`beam.js`) |
| `wire-beam`, `bm-hex` | overlay, tech | follow the `bm-rows` beat of the scene |
| `tally` | tech | `items` [{ fact, label }], `land` |
| `diagram-hold` | overlay | `step`, `fade`, `in`: the diagram fades out, then the rest of the scene fades in; no crossfade into such a scene |
| `placeholder` | overlay | `text` |
| `score-panel`, `score-info`, `score-keys` | score, panel, tech | the music chapter (`music.js`): `stops` [{ at, part }]; `part` |
| `voice-scopes`, `play-card`, `screen-note`, `score-diff` | scope, panel, tech | `mark`, `skip`; `view` |
| `conversion`, `conversion-legend`, `format-losses`, `round-trip`, `roundtrip-card`, `roundtrip-losses` | overlay, panel, tech | scene frames of the emphases; layout `convert` |

All music components read shot `sidsource` through `facts.sidsource` and `facts.formats`. A component with `undimmed: true`
is never dimmed.

The indicator is drawn by `app.js` in every full scene of chapters 1-6 except the cards; its names are the card titles
(`chapterList` in `indicator.js`).

## Stills

Register `stills.set("thumbnail", { width: 1280, height: 720, render(ctx) })` in `index.js`;
`node video/render.mjs --still thumbnail` writes `video/.cache/render/thumbnail.png`. `ctx.shot(name)` knows only the
shots that the loaded cut lists.

## `facts.json` paths used by the timeline

`install.claudeCode.vice`. The YouTube text and the claims use more of them.
