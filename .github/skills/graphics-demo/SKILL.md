---
name: graphics-demo
description: Use when a C64 sprite, tile, font, PETSCII or picture, still or animated, is to be made, also as mere assembler data; drawn as text or SVG, with a preview. Also for screenshots of the C64 or VICE.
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
   Files from an image, without a backend: `convert_sprites`, `convert_font` (`#sprites-and-fonts-from-an-image`), `convert_tiles` (`#characters-and-tiles-from-an-image`), `render_bitmap` with `outputPath` (`#bitmap-pictures`) and `import` of an editor file (`#editor-files`).
   To check movement, flicker or a raster effect: `capture_sequence`, then `analyze_motion`; to compare with an expected picture: `compare_frames` (`#motion-and-comparison`).
2. When the request needs custom loader logic, delegate code generation to `.github/skills/basic-program/SKILL.md` or `.github/skills/assembly-program/SKILL.md`.
3. Reference `c64://graphics/vic/spec` and any character-set or PETSCII resources needed for the chosen mode. For Upic read `c64://ultimate/upic`; for picture files, palettes and animation loaded from storage read `c64://ultimate/streaming`. Upic cannot be previewed on VICE (no turbo, no sub-slot timing): capture the video stream on `c64u`, and do not call `read_screen` or `read` while it runs, because REST memory access stalls the CPU through DMA. <!-- A:UPIC-093 A:UPIC-091 -->

Host bitmap inputs must be files (or inline `svg`), not URLs, of at most 4096 by 4096 pixels, in the working directory, `~/.c64bridge` or the temp directory; `C64BRIDGE_ALLOWED_DIRS` adds directories. Graphics and charset memory spans must avoid `$D000-$DFFF` I/O.

## Validation

1. Use `c64_memory` with `op: "read_screen"` for text-mode validation.
2. Use `c64_graphics` with `op: "capture_frame"` and `format: "png"` for a picture of the screen (C64U/U64 and VICE, not U2); size and source of a frame: `#captured-frames`. <!-- A:TOOL-106 -->
3. For an animated GIF use `op: "record"` on C64U/U64 and `capture_sequence` with `gif` on VICE: `#captured-frames`.
4. Summarize the resulting mode, palette choices, and any captured assets.

## Safety

- Confirm before resets or teardown steps that would disrupt the current display state.

## Sprites and fonts from an image

For game assets from an image, use the offline `c64_graphics` operations (no backend needed). `op: "convert_sprites"` with `inputPath`, `outputDir`, `name`, `mode: "hires" | "multicolor"` and optional `cellWidth` (default 24), `cellHeight` (default 21), `sharedColors: [$D025, $D026]` (default: the pair that changes the fewest pixels) and `overlay: true` (multicolor only: each cell becomes a hires outline sprite in the darkest colour, then a multicolor fill sprite; give the outline the lower hardware sprite number) writes `<name>.bin` (64 bytes per sprite), `<name>.inc` (labels, `<name>_frame_table` with the sprite pointer values, colour table; set `*=` to a multiple of 64 before including) and `<name>.png`. In multicolor mode the sheet is drawn at full width, 24 pixels per sprite, each multicolor pixel two source pixels wide (a pair with one transparent pixel uses the opaque one; differing pairs are counted in `warnings`); `cellWidth` must be even. Existing output files are refused unless `overwrite: true`. `convert_font` guesses the paper colour (transparency, else the most frequent colour) and warns when the guess is ambiguous; pass `background` (0-15 or `transparent`) to choose it. A sprite that needs more colours than the mode allows is listed under `clashes` with its position in the sheet. `op: "convert_font"` with `inputPath`, `outputDir`, `name` turns an image of 8x8 glyphs (at most 256, read left to right and top to bottom) into `<name>.bin`, `<name>.inc` and `<name>.png` in screen-code order.
Without `sharedColors` in multicolor mode, `convert_sprites` takes the pair for which the fewest pixels change colour, so no other pair gives fewer replaced pixels for the whole sheet; to remove a clash, change the drawing. <!-- A:TOOL-949 -->
Draw source images with the exact RGB values of the Palette section of `c64://graphics/vic/spec`. <!-- A:TOOL-944 -->
When a result has a warning about colours that are not in the palette, check the listed colour indexes; pictures in a known C64 palette (`sourcePalette`) are translated. <!-- A:TOOL-946 -->

## Characters and tiles from an image

`op: "convert_tiles"` with `inputPath`, `outputDir`, `name` and `colorMode: "char" | "tile"` (optional `tileWidth`, `tileHeight`, multiples of 8; default: the size that `pixels` show, else 8) turns an image into `<name>.chr` (deduplicated characters, hires unless `mode` says otherwise, 8 bytes each, at most 256, reported as `charsUsed` of 256), `<name>.tiles` (character numbers per tile), `<name>.col` (ink colour per tile or per character), `<name>.map` (tile number per map cell; 16-bit little-endian words above 256 tiles), `<name>.inc` and `<name>.png`. Transparent pixels are paper: an image with transparent pixels gets a paper colour (`background`) that it does not use, or, when that would lose more pixels, one that it uses, which `warnings` says. <!-- A:TOOL-940 -->
Without `background`, the paper colour is the one with which the fewest pixels change colour, the most frequent colour when several are equal; pass `background: "0"` to `"15"` to choose it. <!-- A:TOOL-986 -->
`mode: "multicolor"` writes multicolor characters for scrolling games: draw the image at full width with pixels two source pixels wide. `sharedColors` in the result are $D022 and $D023 (pass `sharedColors` to choose them), `<name>.col` holds colour RAM values, and a cell with only the paper and one colour from 0 to 7 may use single pixels, because it becomes a hires character. A character has one colour of its own from 0 to 7, so give colours 8 to 15 to the paper and the two shared colours. <!-- A:TOOL-987 -->
Cells with more colours than their mode allows are listed under `clashes`.

## Drawings

Write only the drawing; the answer has the C64 data and a preview. Sources, one per call: `svg`, `pixels`, or a file (`inputPath` for the converters, `imagePath` for the render operations; `.svg` and `.txt` files are read as such). `pixels` is one character per pixel, `0`-`9` and `a`-`f` for the colours, `.` transparent; an empty line or a `name:` line starts the next sprite, glyph or tile; `mirror: "x"` takes each row as the left half; short rows and missing rows are transparent, and a multicolor pixel is one character. <!-- A:TOOL-999l -->
`pixels` animate sprites, tiles and PETSCII, `chars` animate PETSCII, and an `svg` with `<animate>` elements animates sprites and tiles; the tool list names them. <!-- A:TOOL-999x -->

| You want | Write |
| --- | --- |
| a small figure with exact pixels, or a few poses | `pixels`, later poses as changes of the first |
| something that turns, bounces, grows or flies, with any number of pictures | one animated `svg` |
| a detailed figure or monster, and you can make images | one picture with its poses: `#pictures-of-an-image-generator` |
| water, fire, conveyors, lights | `convert_tiles` with an `anim` line |
| a figure or scene of text characters | `render_petscii_art` with `svg` in large flat shapes; `chars` for lettering, small figures and animation |
| a full picture | `render_bitmap` with `svg` or an image file, and a `.prg` in `outputPath` |

`c64_graphics {op:"convert_sprites", mode:"multicolor", mirror:"x", pixels:"....11\n..1111\n.11221"}` is a sprite; `outputDir` and `name` write the files, without them the answer is a preview.
`convert_font` changes single glyphs of the C64 font headed by their character (`pixels:"A:\n..11"`) and with `style` (`bold`, `italic`, `shadow`, `outline`, `double`) changes the whole font, which gives 256 glyphs with the reversed ones. <!-- A:TOOL-999m -->
`convert_tiles` takes one cell of `pixels` for each tile, and `.` is paper, black unless the drawing uses black. <!-- A:TOOL-999n -->
`render_petscii_art` turns a drawing into the closest 40x25 screen on one background colour, shows it, and `outputPath` writes a `.prg` or the 2000 bytes of screen and colours (`.bin`). <!-- A:TOOL-999o -->
`render_bitmap` takes `pixels` too: a picture of up to 320x200, scaled up by the pixel-art rule, with `format: "multicolor"` up to 160 characters a row. <!-- A:TOOL-999p -->

What makes a drawing good:

- Look at the preview as a stranger would: can the subject be named, and does nothing float loose or melt together? If not, correct that part and call once more.
- The outline carries a small figure. Give it the two or three features that tell it from others, larger than in nature, and let gaps of at least one pixel separate limbs, tools and body.
- Use the colours that the mode allows: a body colour, a lighter or darker one for shading, and one for eyes or light. The colour next to the background must differ clearly from it.
- In an animation every picture changes the shape, not only the size: an explosion flashes, opens into a ring and breaks into pieces; cloth, hair and legs move against the body.
- Lines of one pixel need two pixels between them, or they fill up to an area.

## Sprite animations

Multicolor is the default for rows of at most 12 characters: draw 12 double-width pixels a row. A later cell is written as a change of an earlier one, `name = base words:`, with the words `flip`, `flipy`, `left N`, `right N`, `up N`, `down N` (rolled with wrap-around), `swap A B`, and lines `17: pixels` that replace single rows. `anim walk: a b c b @6` shows cells in that order for 6 video frames each; `anim left: walk flip` mirrors an animation, and `anim roll: a left 2` rolls one cell until it repeats. Use `mirror` and `flip` only for things that look right mirrored. <!-- A:TOOL-999q -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"hero", pixels:"a:\n....11\n...1111\n..11..11\n\nb = a:\n3: .11..11\n\nanim walk: a b @8"}` writes the frames, the tables `hero_len`, `hero_speed`, `hero_start`, `hero_seq` and the routine `hero_step` in `art/hero.inc`: `.include` it where the VIC bank allows sprite data, and once per video frame run `ldx #hero_anim_walk`, `jsr hero_step`, `sta $07f8`. The routine takes at most 95 cycles and keeps the state of one object. The answer shows each animation as one row of the preview and names steps that do not change, an outline that jumps at the loop and colours that flicker. <!-- A:TOOL-999r -->

Frames drawn alike are stored once. The routine sets no sprite colour, so the answer names an animation whose frames differ in it. A preview has at most 12 pictures of an animation, spread evenly; with `outputDir` the `.png` files have all of them (for characters `name.frames.png`). <!-- A:TOOL-999w -->

A sequence line takes picture names or numbers, ranges such as `1-8`, a rate `@10fps` (1 to 50 pictures per second, the same time on PAL and NTSC) or `@6` (video frames per picture), and `once` or `pingpong`; without them it loops at 8 pictures per second. <!-- A:TOOL-999t -->

## Animated SVG

Describe a movement once and let `convert_sprites` or `convert_tiles` compute the pictures: the `viewBox` is one picture (24x21 for a sprite), `dur` gives the length and `anim` the rate, so `anim: "@10fps"` and `anim: "@50fps"` give 10 or 50 pictures of one second. `anim` takes a name and the words of a sequence line (`"walk: @10fps pingpong"`); without it the animation is `move` at 8 pictures per second. SMIL `animate`, `animateTransform` (translate, rotate, scale), `animateMotion` (`path`, `rotate="auto"`) and `set` are evaluated; what is not, CSS `@keyframes` included, is refused by name. Equal pictures are stored once, and each sprite of the figure keeps one colour. <!-- A:TOOL-999u -->
A movement in both directions is one drawing and one call: `anim: "right: @6fps; left: right flip"`. <!-- A:TOOL-998b -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"ball", anim:"bounce: @10fps", svg:"<svg viewBox='0 0 24 21'><ellipse cx='12' cy='4' rx='4' ry='4' fill='#fff'><animate attributeName='cy' values='4;16;4' dur='1s' repeatCount='indefinite'/><animate attributeName='ry' values='4;4;2;4;4' keyTimes='0;.4;.5;.6;1' dur='1s' repeatCount='indefinite'/></ellipse></svg>"}` <!-- A:TOOL-999y -->

## Pictures of an image generator

A model that makes images writes few tokens for a detailed figure. Ask it for one picture with this content: pixel art with flat colours and dark outlines, all poses in one row or grid with wide gaps, the same size and design in each pose, one plain background colour that the figure does not have, no text, no shadow. Eight key poses of one movement are a good number; more in one picture tend to repeat. Shiny, smooth or photographic pictures become blotches.

Copy the file into the working directory when the generator saves it elsewhere. `c64_graphics {op:"convert_sprites", inputPath:"frog.png", frames:4, fit:"auto", mode:"multicolor", outputDir:"art", name:"frog", anim:"1-4 @8fps"}` finds the figures, gives them one scale and one set of colours and returns a preview; `fit` is the size in sprites (`1x1`, `2x1`, `1x2`, `2x2`), `frames` the number of figures that must be found, `count` how many of them to keep, `inputPaths` several pictures in order, and `movement: "table"` takes the jump out of the pictures and writes it as tables. <!-- A:TOOL-999z -->

A tile set (squares with gaps on a magenta background, or a seamless sheet with `frames`) becomes multicolor characters, 16x16 tiles and a map in sheet order: `c64_graphics {op:"convert_tiles", inputPath:"tiles.png", frames:8, outputDir:"art", name:"land"}`. <!-- A:TOOL-998a -->

## Animated characters

`convert_tiles` takes the same `anim` lines: water, fire, conveyors and lights move by changing the characters, so every place on the screen that shows them moves at once. The tile of the first frame is the one in the map, and cells that only later frames use are not tiles. By default (`animation: "chars"`) the include file has the frames and `name_animate`, which rewrites the changed characters and states its cycles; call it once per video frame in the lower border. `animation: "sets"` writes up to 4 charsets of 2 KB and `name_animate` switches `$D018`, which costs no copying. All frames of a tile have the same colours. <!-- A:TOOL-999s -->

`c64_graphics {op:"convert_tiles", outputDir:"art", name:"land", pixels:"wall:\n11111111\n1...1...\n\nwater:\n..66....\n.6..6...\n\nanim flow: water left 2 @8"}` then `.include "land.inc"` at a 2 KB boundary of the VIC bank, write `land_tile_chars` to screen memory, set `$D018` to that charset and run `jsr land_animate` once per frame.

## PETSCII animation

`render_petscii_art` takes `chars`, rows of the C64's own characters (blocks, lines, card suits; `" |7"` ends a row in colour 7, `" |2277"` colours column by column, `color 7` and `color ♥=2` set defaults, `at 10,5` places it), as a still screen or, with `anim` lines, as frames: `name:` starts one, `b = a:` copies one and `2: text` or `2,5: text` changes a row or cells, and `anim go: a right 1 x10` moves a frame over the screen. Frames of `pixels` work too. `outputPath` `hero.prg` writes a program that runs, `hero.inc` with `hero_init`, `hero_animate` (X = `hero_anim_name`, once per video frame at raster line 251) and `hero_reset`, and `hero.bin` with screen and colours of every picture. A step writes only the cells that change; the answer states its cycles, whether it fits into one vertical blank on PAL and NTSC and whether it tears. <!-- A:TOOL-999v -->

`c64_graphics {op:"render_petscii_art", outputPath:"art/man.prg", chars:"color 7\na:\n ●\n╱█╲\n╱ ╲\nb = a:\n2: ─█─\nanim walk: a b @8"}`

## Bitmap pictures

To create a picture without a source file, write SVG (`viewBox="0 0 320 200"`) and pass it to `render_bitmap` as `svg`, or as a `.svg` file in `imagePath`: the answer has a 320x200 preview of the converted picture, so change the drawing and call again; `display: false` leaves the machine alone, and `preview: true` gives the preview for a pixel image too. <!-- A:TOOL-999i -->
In SVG, `<text>` is drawn in the C64 font in capitals (`font-size` 8 is one character cell), without `<tspan>`, and nothing outside the source is loaded, except `data:image` PNG, JPEG or GIF URIs. An RGB value of the Palette section of `c64://graphics/vic/spec` means that colour. <!-- A:TOOL-999j -->
`fill="#7"` is C64 colour 7 in every `svg`, `#0` to `#f` as in `pixels`; a colour that does not exist is reported. <!-- A:TOOL-998c -->
When only hires and multicolor were tried and the picture is not exact, `hint` says that a `.prg` in `outputPath` also tries FLI; for a picture of more than 16 colours the text states `clashCells` without the cells. <!-- A:TOOL-999k -->
`render_bitmap` scales the picture to the screen: one with at most 16 colours (pixel art) keeps its exact colours when it is enlarged, so 160x100 or 80x50 pixels are enough to draw on; any other picture is interpolated. <!-- A:TOOL-942 -->
`render_bitmap` converts any picture: each 8x8 cell gets the colours with the smallest perceptual error, a picture with more than 16 colours is dithered, and the closer of hires and multicolor is taken, or the closest of all four modes for a `.prg` in `outputPath`; naming `format` `hires` or `multicolor` means, for a pixel image, no dither and background 0 unless you set them; `meanError` says how far the result is from the source. <!-- A:TOOL-999d -->
`format` `afli` (hires) and `fli` (multicolour) change the screen colours on every raster line and are taken by themselves only for a `.prg` in `outputPath` and when that lowers `meanError` by more than 0.1: a viewer program shows them (`display` runs it, `outputPath` writes the `.prg`), it keeps the CPU busy, and the three left character columns show one colour per line in `fli`; in `afli` two sprites draw them, with five colours per line. Pass `hires` or `multicolor` when your own code needs the bitmap. <!-- A:TOOL-999h -->
`render_bitmap` with `outputPath` writes a program that shows the picture (`.prg`, started with RUN on PAL or NTSC), a Koala (`.koa`, 10003 bytes) or an Art Studio (`.art`, 9009 bytes) file, `display: false` skips the backend, and `dither` is `none`, `ordered` or `diffusion`; `clashCells` counts the cells over the colour limit and `clashes` lists up to 48 of them in 320x200 display coordinates. <!-- A:TOOL-999e --> <!-- A:TOOL-999g -->

## Editor files

`op: "import"` with `inputPath`, `outputDir`, `name` (format from the extension or content: spd, spm, ctm, tmx, petmate, koala, artstudio) reads an editor file into the converter output; `editor` on `convert_sprites` (`spd`, `spm`) and `convert_tiles` (`ctm`) writes one for an editor.

## Motion and comparison

`op: "capture_sequence"` with `frames` (1 to 2000) and `outputDir` writes numbered PNG frames and `sequence.json` from the running machine, with optional `contactSheet` and `gif`. `op: "analyze_motion"` with `sequenceDir` (a `capture_sequence` output) reports duplicate frames, frames lost in the stream (kept apart), the rows that stay the same (`still`) and how the others change (`changing`), and with `scroll: true` the scroll vector, judder frames and tearing rows; `sprites: [[x, y, width, height, color], ...]` reports per-frame sprite visibility and its percentage (rectangles are in frame pixels, which depend on the video standard: PAL C64U/U64 stream 384x272 and VICE canvas 504x312, NTSC stream 384x240; the NTSC VICE canvas size has not been recorded; the stream size is not measured on the C64U; width and height at least 1, color 0 to 15, at most 32; a sprite counts as visible when any pixel of that colour is in the rectangle, so choose a rectangle without that colour in the background). The scroll analysis covers the area that changes, so a lone moving sprite reads as a scroll. At most 2000 frames of at most 1024x1024 pixels; shifts up to 8 px per frame; lists over 100 entries become `{total, first}`. `op: "compare_frames"` with `goldenPath` and `framePath` (or `capture: true`), optional `maskPath` (white pixels ignored) and `tolerance`, returns `pass`, `changedPixels` and `boundingBox`.
To check a raster effect, read `changing`: each entry has `rows` and `columns` (first and last), `every` (frames between changes, `"once"` with `frame`, or `"irregular"`) and `changes`. A scroller has `moves`, its step in pixels. A line that should be still but is listed with `pictures`, the number of different pictures it shows, flickers; one row with a part of the columns is a raster split without a stable raster. <!-- A:TOOL-989 -->
On a PAL capture from VICE the raster line is the row plus `rasterLineOfRow0` (1). <!-- A:TOOL-991 -->
`region: [x, y, width, height]` analyses a part of the frame; use it to measure one scroller while other things move. <!-- A:TOOL-990 -->
With `scroll: true`, `bands` lists rows with a steady speed of their own, such as a parallax split; they are not tearing. <!-- A:TOOL-988 -->
When rows move at different speeds, judder and tearing are measured against the speed of each layer: an entry of `judderFrames` then has the first and last row of its layer in `rows`, and a band that does not step in every frame has `every`, the frames between two steps. <!-- A:TOOL-988b -->

## Captured frames

Use `c64_graphics` with `op: "capture_frame"` for full-frame verification (C64U/U64 and VICE, not U2). Pass `format: "png"` (at most 4 frames) to receive viewable images; raw pixels are off by default and need `includePixels: true` with a small `count`. On C64U/U64 one frame is a screenshot of the firmware where it has that call. Otherwise, and for more frames, the capture reuses a running stream without touching the device and reports `source` and the age of each frame; without a running stream it starts one briefly, which read-only mode refuses. On VICE a frame is the whole 504x312 canvas on PAL (`area: "canvas"`, the default; the NTSC canvas size is not verified); `area: "displayed"` crops it to the 384x272 displayed area at (104,15) on PAL, and on any other canvas size returns the whole canvas with a warning; the video stream of the C64U and U64 is 384x272 on PAL and 384x240 on NTSC (not measured on the C64U). <!-- A:TOOL-895 -->

`capture_frame` with `outputPath` writes one frame as a PNG file of the host; `area: "screen"` (VICE only) is the 320x200 text window, so a capture compares with a picture pixel by pixel. <!-- A:TOOL-999f -->

Streams come over Ethernet, or over Wi-Fi when there is no Ethernet, with the same pixels; `interface` selects one. <!-- A:TOOL-764c -->

To show motion on C64U/U64, use `c64_graphics` with `op: "record"` (C64U/U64 only; on VICE use `capture_sequence` with `gif`) (`durationMs` 200 to 30000, `fps` up to 25, and floor(seconds x fps) + 1 at most 300 frames, so at 25 fps durations up to 11999 ms are accepted and 12000 ms is refused) to write an animated GIF; it writes a host file, so it needs `full` or `no-destructive` access (read-only mode refuses it even while a stream runs), and it starts a stream only when none runs. If no frame arrives on C64U/U64, check the stream with `.github/skills/stream-control/SKILL.md` (`c64_stream` `status`): multicast may not reach this host.
