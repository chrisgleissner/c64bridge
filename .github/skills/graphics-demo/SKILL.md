---
name: graphics-demo
description: Use when the user wants PETSCII art, sprites, bitmap or character-set graphics created, or a frame captured from the C64 or VICE.
---

## Intent

Use this skill when the user wants visual output on the C64, whether generated directly through graphics tools or through supporting BASIC or assembly loaders.

For a moving demo or intro (raster bars, scroller, music) use `.github/skills/assembly-program/SKILL.md`.

## Inputs

- Desired visual mode: PETSCII, text banner, sprite, bitmap, frame capture, or Upic (Elite II and C64U only; U64 and Elite MK1 show an unverified picture, U2 cartridges are excluded). <!-- A:UPIC-010 -->
- Artistic direction, palette constraints, and target backend.
- Whether the user wants a preview, a rendered asset, or a running program.

## Execution

1. For direct graphics generation, use `c64_graphics` with the relevant operation such as `render_petscii_art`, `render_petscii_text`, `render_sprite`, `render_bitmap`, or `capture_frame`.
1a. For game assets from an image, use the offline `c64_graphics` operations (no backend needed). `op: "convert_sprites"` with `inputPath`, `outputDir`, `name`, `mode: "hires" | "multicolor"` and optional `cellWidth` (default 24), `cellHeight` (default 21), `sharedColors: [$D025, $D026]` (default: the pair that changes the fewest pixels) and `overlay: true` (multicolor only: each cell becomes a hires outline sprite in the darkest colour, then a multicolor fill sprite; give the outline the lower hardware sprite number) writes `<name>.bin` (64 bytes per sprite), `<name>.inc` (labels, `<name>_frame_table` with the sprite pointer values, colour table; set `*=` to a multiple of 64 before including) and `<name>.png`. In multicolor mode the sheet is drawn at full width, 24 pixels per sprite, each multicolor pixel two source pixels wide (a pair with one transparent pixel uses the opaque one; differing pairs are counted in `warnings`); `cellWidth` must be even. Existing output files are refused unless `overwrite: true`. `convert_font` guesses the paper colour (transparency, else the most frequent colour) and warns when the guess is ambiguous; pass `background` (0-15 or `transparent`) to choose it. A sprite that needs more colours than the mode allows is listed under `clashes` with its position in the sheet. `op: "convert_font"` with `inputPath`, `outputDir`, `name` turns an image of 8x8 glyphs (at most 256, read left to right and top to bottom) into `<name>.bin`, `<name>.inc` and `<name>.png` in screen-code order.
   Without `sharedColors` in multicolor mode, `convert_sprites` takes the pair for which the fewest pixels change colour, so no other pair gives fewer replaced pixels for the whole sheet; to remove a clash, change the drawing. <!-- A:TOOL-949 -->
   Draw source images with the exact RGB values of the Palette section of `c64://graphics/vic/spec`. <!-- A:TOOL-944 -->
   When a result has a warning about colours that are not in the palette, check the listed colour indexes; pictures in a known C64 palette (`sourcePalette`) are translated. <!-- A:TOOL-946 -->
1b. `op: "convert_tiles"` with `inputPath`, `outputDir`, `name` and `colorMode: "char" | "tile"` (optional `tileWidth`, `tileHeight`, multiples of 8, default 8) turns an image into `<name>.chr` (deduplicated hires characters, 8 bytes each, at most 256, reported as `charsUsed` of 256), `<name>.tiles` (character numbers per tile), `<name>.col` (ink colour per tile or per character), `<name>.map` (tile number per map cell; 16-bit little-endian words above 256 tiles), `<name>.inc` and `<name>.png`. The paper colour (`background`) is the most frequent colour, and transparent pixels are paper: an image with transparent pixels gets a paper colour that it does not use, or, when that would lose more pixels, one that it uses, which `warnings` says. <!-- A:TOOL-940 -->
   Cells with more than one ink are listed under `clashes`.
   `render_bitmap` scales the picture to the screen: one with at most 16 colours (pixel art) keeps its exact colours when it is enlarged, so 160x100 or 80x50 pixels are enough to draw on; any other picture is interpolated. <!-- A:TOOL-942 -->
   `render_bitmap` with `outputPath` also writes a Koala (`fileFormat: "koala"`, multicolor, 10003 bytes) or Art Studio (`"artstudio"`, hires, 9009 bytes) file, `display: false` skips the backend, and `dither` is `none` (default), `ordered` or `diffusion`; its `clashes` list cells over the colour limit in 320x200 display coordinates.
1c. `op: "import"` with `inputPath`, `outputDir`, `name` (format from the extension or content: spd, spm, ctm, tmx, petmate, koala, artstudio) reads an editor file into the converter output; `editor` on `convert_sprites` (`spd`, `spm`) and `convert_tiles` (`ctm`) writes one for an editor.
1d. `op: "capture_sequence"` with `frames` (1 to 2000) and `outputDir` writes numbered PNG frames and `sequence.json` from the running machine, with optional `contactSheet` and `gif`. `op: "analyze_motion"` with `sequenceDir` (a `capture_sequence` output) reports duplicate frames, frames lost in the stream (kept apart), and with `scroll: true` the scroll vector, judder frames and tearing rows; `sprites: [[x, y, width, height, color], ...]` reports per-frame sprite visibility and its percentage (rectangles are in frame pixels, which depend on the video standard: PAL C64U/U64 stream 384x272 and VICE canvas 504x312, NTSC stream 384x240; the NTSC VICE canvas size has not been recorded; the stream size is not measured on the C64U; width and height at least 1, color 0 to 15, at most 32; a sprite counts as visible when any pixel of that colour is in the rectangle, so choose a rectangle without that colour in the background). The scroll analysis covers the area that changes, so a lone moving sprite reads as a scroll. At most 2000 frames of at most 1024x1024 pixels; shifts up to 8 px per frame; lists over 100 entries become `{total, first}`. `op: "compare_frames"` with `goldenPath` and `framePath` (or `capture: true`), optional `maskPath` (white pixels ignored) and `tolerance`, returns `pass`, `changedPixels` and `boundingBox`.
2. When the request needs custom loader logic, delegate code generation to `.github/skills/basic-program/SKILL.md` or `.github/skills/assembly-program/SKILL.md`.
3. Reference `c64://graphics/vic/spec` and any character-set or PETSCII resources needed for the chosen mode. For Upic read `c64://ultimate/upic`; for picture files, palettes and animation loaded from storage read `c64://ultimate/streaming`. Upic cannot be previewed on VICE (no turbo, no sub-slot timing): capture the video stream on `c64u`, and do not call `read_screen` or `read` while it runs, because REST memory access stalls the CPU through DMA. <!-- A:UPIC-093 A:UPIC-091 -->

Host bitmap inputs must be files, not URLs, of at most 4096 by 4096 pixels, in the working directory, `~/.c64bridge` or the temp directory; `C64BRIDGE_ALLOWED_DIRS` adds directories. Graphics and charset memory spans must avoid `$D000-$DFFF` I/O.

## Validation

1. Use `c64_memory` with `op: "read_screen"` for text-mode validation.
2. Use `c64_graphics` with `op: "capture_frame"` for full-frame verification (C64U/U64 and VICE, not U2). <!-- A:TOOL-106 --> Pass `format: "png"` (at most 4 frames) to receive viewable images; raw pixels are off by default and need `includePixels: true` with a small `count`. On C64U/U64 the capture reuses a running stream without touching the device and reports `source` and the age of each frame; without a running stream it starts one briefly, which read-only mode refuses. On VICE a frame is the whole 504x312 canvas on PAL (`area: "canvas"`, the default; the NTSC canvas size is not verified); `area: "displayed"` crops it to the 384x272 displayed area at (104,15) on PAL, and on any other canvas size returns the whole canvas with a warning; the video stream of the C64U and U64 is 384x272 on PAL and 384x240 on NTSC (not measured on the C64U). <!-- A:TOOL-895 -->
3. To show motion on C64U/U64, use `c64_graphics` with `op: "record"` (C64U/U64 only; on VICE use `capture_sequence` with `gif`) (`durationMs` 200 to 30000, `fps` up to 25, and floor(seconds x fps) + 1 at most 300 frames, so at 25 fps durations up to 11999 ms are accepted and 12000 ms is refused) to write an animated GIF; it writes a host file, so it needs `full` or `no-destructive` access (read-only mode refuses it even while a stream runs), and it starts a stream only when none runs. If no frame arrives on C64U/U64, check the stream with `.github/skills/stream-control/SKILL.md` (`c64_stream` `status`): multicast may not reach this host.
4. Summarize the resulting mode, palette choices, and any captured assets.

## Safety

- Confirm before resets or teardown steps that would disrupt the current display state.
