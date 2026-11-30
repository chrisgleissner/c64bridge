---
name: graphics-demo
description: Use when the user wants PETSCII art, sprites, bitmap or character-set graphics created, or a frame captured from the C64 or VICE.
---

## Intent

Use this skill when the user wants visual output on the C64, whether generated directly through graphics tools or through supporting BASIC or assembly loaders.

## Inputs

- Desired visual mode: PETSCII, text banner, sprite, bitmap, frame capture, or Upic (Ultimate only).
- Artistic direction, palette constraints, and target backend.
- Whether the user wants a preview, a rendered asset, or a running program.

## Execution

1. For direct graphics generation, use `c64_graphics` with the relevant operation such as `render_petscii_art`, `render_petscii_text`, `render_sprite`, `render_bitmap`, or `capture_frame`.
1a. `op: "convert_tiles"` with `inputPath`, `outputDir`, `name` and `colorMode: "char" | "tile"` (optional `tileWidth`, `tileHeight`, multiples of 8, default 8) turns an image into `<name>.chr` (deduplicated hires characters, 8 bytes each, at most 256, reported as `charsUsed` of 256), `<name>.tiles` (character numbers per tile), `<name>.col` (ink colour per tile or per character), `<name>.map` (tile number per map cell; 16-bit little-endian words above 256 tiles), `<name>.inc` and `<name>.png`. The paper colour is the most frequent colour; cells with more than one ink are listed under `clashes`. `render_bitmap` with `outputPath` also writes a Koala (`fileFormat: "koala"`, multicolor, 10003 bytes) or Art Studio (`"artstudio"`, hires, 9009 bytes) file, `display: false` skips the backend, and `dither` is `none` (default), `ordered` or `diffusion`; its `clashes` list cells over the colour limit in 320x200 display coordinates.
1b. `op: "import"` with `inputPath`, `outputDir`, `name` (format from the extension or content: spd, spm, ctm, tmx, petmate, koala, artstudio) reads an editor file into the converter output; `editor` on `convert_sprites` (`spd`, `spm`) and `convert_tiles` (`ctm`) writes one for an editor.
1a. For game assets from an image, use the offline `c64_graphics` operations (no backend needed). `op: "convert_sprites"` with `inputPath`, `outputDir`, `name`, `mode: "hires" | "multicolor"` and optional `cellWidth` (default 24), `cellHeight` (default 21), `sharedColors: [$D025, $D026]` (default: the two colours used by most sprites) and `overlay: true` (multicolor only: each cell becomes a hires outline sprite in the darkest colour, then a multicolor fill sprite; give the outline the lower hardware sprite number) writes `<name>.bin` (64 bytes per sprite), `<name>.inc` (labels, `<name>_frame_table` with the sprite pointer values, colour table; set `*=` to a multiple of 64 before including) and `<name>.png`. In multicolor mode the sheet is drawn at full width, 24 pixels per sprite, each multicolor pixel two source pixels wide (a pair with one transparent pixel uses the opaque one; differing pairs are counted in `warnings`); `cellWidth` must be even. Existing output files are refused unless `overwrite: true`. `convert_font` guesses the paper colour (transparency, else the most frequent colour) and warns when the guess is ambiguous; pass `background` (0-15 or `transparent`) to choose it. A sprite that needs more colours than the mode allows is listed under `clashes` with its position in the sheet. `op: "convert_font"` with `inputPath`, `outputDir`, `name` turns an image of 8x8 glyphs (at most 256, read left to right and top to bottom) into `<name>.bin`, `<name>.inc` and `<name>.png` in screen-code order.
1c. `op: "capture_sequence"` with `frames` (1 to 2000) and `outputDir` writes numbered PNG frames and `sequence.json` from the running machine, with optional `contactSheet` and `gif`. `op: "compare_frames"` with `goldenPath` and `framePath` (or `capture: true`), optional `maskPath` (white pixels ignored) and `tolerance`, returns `pass`, `changedPixels` and `boundingBox`
2. When the request needs custom loader logic, delegate code generation to `.github/skills/basic-program/SKILL.md` or `.github/skills/assembly-program/SKILL.md`.
3. Reference `c64://graphics/vic/spec` and any character-set or PETSCII resources needed for the chosen mode. For Upic read `c64://ultimate/upic`; for picture files, palettes and animation loaded from storage read `c64://ultimate/streaming`. Upic cannot be previewed on VICE: capture on `c64u` and avoid memory reads while it runs.

Host bitmap inputs must satisfy the [host path restrictions](../../../doc/hardening-behavior.md), use files rather than URLs, and fit within 4096 by 4096 pixels. Graphics and charset memory spans must avoid `$D000-$DFFF` I/O.

## Validation

1. Use `c64_memory` with `op: "read_screen"` for text-mode validation.
2. Use `c64_graphics` with `op: "capture_frame"` for full-frame verification. Pass `format: "png"` (at most 4 frames) to receive viewable images; raw pixels are off by default and need `includePixels: true` with a small `count`. On C64U/U64 the capture reuses a running stream without touching the device and reports `source` and the age of each frame; without a running stream it starts one briefly, which read-only mode refuses.
3. To show motion, use `c64_graphics` with `op: "record"` (`durationMs` up to 30000, `fps` up to 25, at most 300 frames) to write an animated GIF; it writes a host file, so it needs `full` or `no-destructive` access (read-only mode refuses it even while a stream runs), and it starts a stream only when none runs.
4. Summarize the resulting mode, palette choices, and any captured assets.

## Safety

- Confirm before resets or teardown steps that would disrupt the current display state.
