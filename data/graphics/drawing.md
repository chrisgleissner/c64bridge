# Drawing and converting C64 graphics

Reference for the operations of `c64_graphics` that turn drawings and pictures into C64 data, and for captured frames. Which operation fits a job: `c64://skills/graphics-demo`.

## Sprites and fonts from an image

For game assets from an image, use the offline `c64_graphics` operations (no backend needed). `op: "convert_sprites"` with `inputPath`, `outputDir`, `name`, `mode: "hires" | "multicolor"` and optional `cellWidth` (default 24, at most 192), `cellHeight` (default 21, at most 210), `sharedColors: [$D025, $D026]` (default: the pair that changes the fewest pixels) and `overlay: true` (each sprite becomes a hires outline sprite in the darkest colour, then a multicolor fill sprite: `#sprite-overlays`) writes `<name>.bin` (64 bytes per sprite), `<name>.inc` (labels, `<name>_frame_table` with the sprite pointer values, colour table; set `*=` to a multiple of 64 before including) and `<name>.png`. In multicolor mode the sheet is drawn at full width, 24 pixels per sprite, each multicolor pixel two source pixels wide (a pair with one transparent pixel uses the opaque one; differing pairs are counted in `warnings`); `cellWidth` must be even. Existing output files are refused unless `overwrite: true`. `convert_font` guesses the paper colour (transparency, else the most frequent colour) and warns when the guess is ambiguous; pass `background` (0-15 or `transparent`) to choose it. A sprite that needs more colours than the mode allows is listed under `clashes` with its position in the sheet. `op: "convert_font"` with `inputPath`, `outputDir`, `name` turns an image of 8x8 glyphs (at most 256, read left to right and top to bottom) into `<name>.bin`, `<name>.inc` and `<name>.png` in screen-code order.
Without `sharedColors` in multicolor mode, `convert_sprites` takes the pair for which the fewest pixels change colour, so no other pair gives fewer replaced pixels for the whole sheet; to remove a clash, change the drawing. <!-- A:TOOL-949 -->
Draw source images with the exact RGB values of the Palette section of `c64://graphics/vic/spec`. <!-- A:TOOL-944 -->
When a result has a warning about colours that are not in the palette, check the listed colour indexes; pictures in a known C64 palette (`sourcePalette`) are translated. <!-- A:TOOL-946 -->

## Characters and tiles from an image

`op: "convert_tiles"` with `inputPath`, `outputDir`, `name` and `colorMode: "char" | "tile"` (optional `tileWidth`, `tileHeight`, multiples of 8; default: the size that `pixels` show, else 8) turns an image into `<name>.chr` (deduplicated characters, hires unless `mode` says otherwise, 8 bytes each, at most 256, reported as `charsUsed` of 256), `<name>.tiles` (character numbers per tile), `<name>.col` (ink colour per tile or per character), `<name>.map` (tile number per map cell; 16-bit little-endian words above 256 tiles), `<name>.inc` and `<name>.png`. Transparent pixels are paper: an image with transparent pixels gets a paper colour (`background`) that it does not use, or, when that would lose more pixels, one that it uses, which `warnings` says. <!-- A:TOOL-940 -->
Without `background`, the paper colour is the one with which the fewest pixels change colour, the most frequent colour when several are equal; pass `background: "0"` to `"15"` to choose it. <!-- A:TOOL-986 -->
`mode: "multicolor"` writes multicolor characters for scrolling games: draw the image at full width with pixels two source pixels wide. `sharedColors` in the result are $D022 and $D023 (pass `sharedColors` to choose them), `<name>.col` holds colour RAM values, and a cell with only the paper and one colour from 0 to 7 may use single pixels, because it becomes a hires character. A character has one colour of its own from 0 to 7, so give colours 8 to 15 to the paper and the two shared colours. <!-- A:TOOL-987 -->
Cells with more colours than their mode allows are listed under `clashes`.

## Finished pictures

Write the things of the request as a list of names in `draw`, in their own words, in the first call. The server has about 600 subjects and 44 materials finished, for sprites and tiles. `missing` in the answer names what it lacks; draw only that, as `<svg>` shapes. <!-- A:TOOL-997g -->

- Sprites: `c64_graphics {op:"convert_sprites", outputDir:"art", name:"foes", draw:"snail, angry dragon, key #7"}`
- Moving both ways: `{op:"convert_sprites", outputDir:"art", name:"dog", draw:"dog", anim:"right: run @8fps; left: right flip"}`. Movements: walk, run, swim, flap, hop, bob, sway, wave, flicker, pulse, spin, turn, open (a claw), strike (an arm).
- Background tiles, 16x16: `{op:"convert_tiles", outputDir:"art", name:"land", draw:"grass, gravel path, pond with moving water, mossy brick wall, tree"}`
- Your own shapes, also between names and with the same movements: `draw:"carrot, <svg viewBox='0 0 24 21'><ellipse cx='12' cy='12' rx='9' ry='8' fill='#5'/></svg>"`, colours `#0` to `#f`.

One call writes the 64tass include file with the data and the routine of an animation, and a PNG preview, which the answer also shows. The files need no reading.

## Pictures by name

The server has pictures of about 600 subjects: animals, monsters, people, vehicles, weapons, items, food, plants, buildings, signs. In `svg` write a name instead of markup; `"teapot #6, owl, key"` gives one sprite for each name. They fill the cell, stand on its lower edge and look to the right. Names take plurals and common synonyms (`mage`, `wizards`), and markup may stand between them: `"lantern, <svg...>, scroll"`. A list draws what it knows; `missing` in the answer gives the nearest names for the rest and the call that adds them. <!-- A:TOOL-998r -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"foes", draw:"snail, angry dragon, double axe #7"}`

- Version: a word before the name, `"angry dragon"`, `"spiral snail"`. The answer lists the other versions of a subject under `versions`; a word that no version has draws the usual picture and is reported there. <!-- A:TOOL-998s -->
- Colour: a colour word before the name or `#0` to `#f` after it. A picture of one colour takes that ink, with a light and a dark tone in multicolor; a coloured one takes shades of it.
- Other words for every subject: `flying` adds wings, `left` turns the picture. <!-- A:TOOL-998y -->
- More sprites with the same two shared colours: give the next call the `sharedColors` of the answer.
- Mode: without `mode`, sprites are multicolor and have a black line around them, so black is the first of the two shared colours. `sharedColors` without black, such as `[8, 15]`, leaves the line out, for a black screen. `overlay: true` adds the fine outline instead. <!-- A:TOOL-996p -->
- About 200 usual game subjects (animals, heroes and monsters, vehicles, weapons, treasure, food, buildings, weather) are drawn pixel by pixel for a multicolor sprite of 24x21, in black, white and one own colour, so lists of them fit one sheet. <!-- A:TOOL-996u -->
- In these, `#6` or a colour word sets the own colour, or the white of a mostly white thing; `sharedColors` replaces black and white. <!-- A:TOOL-996v -->
- Their `walk`, `run`, `flap`, `open` and other movements have own key pictures where the thing needs them; any other movement bends the same pixels. <!-- A:TOOL-996w -->
- Names that only these have, such as `chef`, `van`, `pirate ship`, `milk can` or `smoke`, work in every other size and mode too, drawn from the same pixels. <!-- A:TOOL-996x -->
- Each picture takes the colour that people expect of the thing; in a list it has black, one colour that all share and one of its own. <!-- A:TOOL-996q -->
- Size: `"dragon 48x42"`, or `cellWidth` and `cellHeight`, up to 192x210 in sprites. `convert_tiles` draws 16x16 multicolor tiles, or the size given, up to 64x64; `convert_font` 8x8 glyphs; `render_bitmap` and `render_petscii_art` put the named pictures side by side on the screen. <!-- A:TOOL-998w -->
- In markup: `<use href="owl" x="4" y="0" width="16" height="14" fill="#5"/>` places a picture among your shapes, also inside a group that an `<animate...>` element moves. <!-- A:TOOL-998u -->

Materials for `convert_tiles`, which continue at all four sides, in the same list as pictures: `draw:"grass, animated water, mossy brick, tree"`. <!-- A:TOOL-998x -->

- Ground: `sand` (rippled, dark, wet), `grass` (tall, dry, flowery, dark), `earth` (cracked, muddy, stony), `path` (stone, grey, sandy), `gravel` (brown, sandy), `snow` (drifted), `ice` (cracked), `cobble` (brown, blue), `floor` (checkered, blue, large), `marble` (dark, green), `carpet` (blue), `hay`.
- Walls: `brick` (large, grey, mossy, broken), `stone` (mossy, block, cracked, brown), `dungeon wall` (mossy, dark), `cave wall` (grey, blue), `wood` (upright, light, grey), `metal` (rusty, blue, studded), `grate` (rusty), `fence` (white, iron), `log wall` (dark), `palisade` (dark), `bamboo wall` (green), `sandstone`, `glass wall`, `machine wall` (blue), `crystal` (green, blue), `roof` (blue, brown, thatched), `scales` (red), `leaves` (autumn, dark).
- `water` (deep, shallow, foamy, still), `acid` (bubbling), `lava` (crusted), `waterfall`, `swamp`, `energy field`, `conveyor`, `sky` (pale), `space` (blue).
- Also: `cave floor`, `moon ground`, `horizontal pipe`, `vertical pipe`, `warning stripes`.
- At the usual size, 16x16 in multicolor, these are drawn pixel by pixel, and so are things that games build with: `grass ledge`, `jetty` (over water), `bridge`, `wooden bridge`, `ladder`, `rope`, `chain`, `door`, `window`, `spikes`, `crate`, `barrel`, `sign`, `tree`, `pine tree`, `palm tree`, `bush`, `flowers`, `cactus`, `mushroom`, `rock`, `boulder`, `tree stump`, `parasol`, `tombstone`, `torch`, `lamp post`, `treasure chest`, `campfire`, `coral`, `seaweed`. Ledge, jetty and bridges continue to the sides, ladder, rope and chain up and down. Hires and other sizes draw such a thing from its outline. <!-- A:TOOL-996y -->
- `anim:"campfire: flicker; torch: flicker"` takes the key pictures that are drawn for them, and every other movement bends the pixels of the tile. <!-- A:TOOL-996z -->
- `animated` before water, acid, swamp, lava, waterfall, energy field or conveyor gives four steps; in `anim` the movement is `flow`. An animated tile keeps its place in the list. <!-- A:TOOL-997u -->
- Colours: in multicolor the background is the colour of the first ground in the list (`grass`, `sand`, `snow`, `floor`, ...) unless another ground fits much better, and the pictures and fences stand on it, the pictures with a black or dark line around them; without a ground it is black. `ground` in the answer names it; `background:"0"` or another colour sets it. Each material adapts its light and shadow to the colours that the whole set has, and each character of a picture has its own colour (0 to 7). <!-- A:TOOL-997t -->

Movement: `anim` names one, and the picture is bent before it becomes pixels, so each step is drawn afresh. `walk`, `run` (legs), `swim` (a wave through the body), `wave` (flag), `flicker` (flame), `hop`, `bob`, `sway`, `flap`, `pulse`, `spin`, `turn` (coin), `open` (claw, tongs), `strike` or `throw` (arm, hammer, catapult). Where a picture has a part for it, only that part moves: the grating of a gate rises, a door swings, the lid of a chest lifts, the arm of a catapult throws, the wheels of a car turn with `spin`, and the legs of an animal from the side swing under a still body. <!-- A:TOOL-996t --> A round has 4 pictures, more at a higher rate. With several names each gets its own sequence (`dogWalk`), or name the one that moves: `"go: dog walk; up: bird flap"`. A named picture in markup moves the same way, while your own shapes stand still. <!-- A:TOOL-998v -->

Your own markup without named pictures takes the same movements, `svg:"<svg viewBox='0 0 24 21'>...</svg>", anim:"right: walk @8fps; left: right flip"`: draw the figure once, standing, its legs apart. It keeps its size and place unless a step would leave the cell, and all steps share their colours. <!-- A:TOOL-997e --> In a list it moves beside the names (`drawingWalk`); in a `viewBox` of several sprites each one moves by itself (`cell1Walk`, `cell2Walk`). In `convert_tiles` the `viewBox` is the tile. <!-- A:TOOL-997f -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"dog", draw:"dog", anim:"right: walk @8fps; left: right flip"}`

A walk is best in a side view with separate legs; a front view lifts one side after the other. `walk`, `run` and `swim` take a version of the subject with a whole body, also for `"face bear"`; where the server has only a head the answer says so: take `hop` or `bob`. <!-- A:TOOL-996r -->

Origin and licence, which the first line of the `.inc` file states: Fluent Emoji (Microsoft, MIT) and Noto Emoji (Google, Apache 2.0) ask for no credit in a program; Game Icons (CC BY 3.0) do, so a program that shows one names its author, as `credit` in the answer says it. Licence texts: `data/graphics/picture-licences/`. <!-- A:TOOL-998t -->

## Drawings

Write only the drawing; the answer has the C64 data and a preview. A subject with a name needs no drawing: `#pictures-by-name`. Take `svg` for everything else that has a shape, and write it straight into the call: nothing has to be counted, and the preview is the draft. Take `pixels` for letters, for patterns of a few pixels and to set exact single pixels. A second call replaces the files of the first one; files that somebody else wrote or changed need `overwrite: true`. <!-- A:TOOL-998q -->
Sources, one per call: `svg`, `pixels`, or a file (`inputPath` for the converters, `imagePath` for the render operations; `.svg` and `.txt` files are read as such). `pixels` is one character per pixel, `0`-`9` and `a`-`f` for the colours, `.` transparent; an empty line or a `name:` line starts the next sprite, glyph or tile; `mirror: "x"` takes each row as the left half; short rows and missing rows are transparent, and a multicolor pixel is one character. <!-- A:TOOL-999l -->
`pixels` animate sprites, tiles and PETSCII, `chars` animate PETSCII, and an `svg` with `<animate>` elements animates sprites and tiles; the tool list names them. <!-- A:TOOL-999x -->

`c64_graphics {op:"convert_sprites", mode:"multicolor", mirror:"x", pixels:"....11\n..1111\n.11221"}` is a sprite; `outputDir` and `name`, or `outputPath:"art/hero.png"` for both, write the files; without `outputDir` the answer is a preview. <!-- A:TOOL-997h -->
`convert_font` changes single glyphs of the C64 font headed by their character (`pixels:"A:\n..11"`) and with `style` (`bold`, `italic`, `shadow`, `outline`, `double`) changes the whole font, which gives 256 glyphs with the reversed ones. <!-- A:TOOL-999m -->
`convert_tiles` takes one cell of `pixels` for each tile, and `.` is paper, black unless the drawing uses black. <!-- A:TOOL-999n -->
`render_petscii_art` turns a drawing into the closest 40x25 screen on one background colour, shows it, and `outputPath` writes a `.prg` or the 2000 bytes of screen and colours (`.bin`). <!-- A:TOOL-999o -->
`render_bitmap` takes `pixels` too: a picture of up to 320x200, scaled up by the pixel-art rule, with `format: "multicolor"` up to 160 characters a row. <!-- A:TOOL-999p -->

## Sprite animations

Draw poses side by side in one `svg`, each 24 wide; a shape that several poses share is written once and repeated with `<use>`. `anim` plays the cells by number: `"@8fps"` all of them, `"walk: 1 2 3 2 @8fps; left: walk flip"` named and mirrored. In multicolor the pixels of an `svg` are joined in pairs. <!-- A:TOOL-998p -->

`c64_graphics {op:"convert_sprites", mode:"multicolor", outputDir:"art", name:"blob", anim:"walk: 1-3 @8fps; left: walk flip", svg:"<svg viewBox='0 0 72 21'><g id='b'><ellipse cx='12' cy='10' rx='8' ry='7' fill='#5'/><rect x='6' y='7' width='2' height='3' fill='#1'/></g><use href='#b' x='24'/><use href='#b' x='48'/><path d='M8 16h4v4h-4zM36 16h4v4h-4zM64 16h4v4h-4z' fill='#9'/></svg>"}`

With `pixels`: Multicolor is the default for rows of at most 12 characters: draw 12 double-width pixels a row. A later cell is written as a change of an earlier one, `name = base words:`, with the words `flip`, `flipy`, `left N`, `right N`, `up N`, `down N` (rolled with wrap-around), `swap A B`, and lines `17: pixels` that replace single rows. `anim walk: a b c b @6` shows cells in that order for 6 video frames each; `anim left: walk flip` mirrors an animation, and `anim roll: a left 2` rolls one cell until it repeats. Use `mirror` and `flip` only for things that look right mirrored. <!-- A:TOOL-999q -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"hero", pixels:"a:\n....11\n...1111\n..11..11\n\nb = a:\n3: .11..11\n\nanim walk: a b @8"}` writes the frames, the tables `hero_len`, `hero_speed`, `hero_start`, `hero_seq` and the routine `hero_step` in `art/hero.inc`: `.include` it where the VIC bank allows sprite data, and once per video frame run `ldx #hero_anim_walk`, `jsr hero_step`, `sta $07f8`. The routine takes at most 95 cycles (195 above 50 pictures per second) and keeps the state of one object. The answer shows each animation as one row of the preview and names steps that do not change, an outline that jumps at the loop and colours that flicker. <!-- A:TOOL-999r -->

Frames drawn alike are stored once. The routine sets no sprite colour, so the answer names an animation whose frames differ in it. A preview has at most 12 pictures of an animation, spread evenly; with `outputDir` the `.png` files have all of them (for characters `name.frames.png`). <!-- A:TOOL-999w --> The `.png` of sprites is the preview in large, with gaps and on a neutral colour, ready to be shown. <!-- A:TOOL-996s -->

A sequence line takes picture names or numbers, ranges such as `1-8`, a rate `@10fps` (1 to 60 pictures per second, the same time on PAL and NTSC; PAL shows 50 a second and skips the others) or `@6` (video frames per picture), and `once` or `pingpong`; without them it loops at 8 pictures per second. <!-- A:TOOL-999t -->

## Animated SVG

Describe a movement once and let `convert_sprites` or `convert_tiles` compute the pictures: the `viewBox` is one picture (24x21 for a sprite), `dur` gives the length and `anim` the rate, so `anim: "@10fps"`, `anim: "@50fps"` and `anim: "@60fps"` give 10, 50 or 60 pictures of one second. `anim` takes a name and the words of a sequence line (`"walk: @10fps pingpong"`); without it the animation is `move` at 8 pictures per second. SMIL `animate`, `animateTransform` (translate, rotate, scale), `animateMotion` (`path`, `rotate="auto"`) and `set` are evaluated; what is not, CSS `@keyframes` included, is refused by name. Equal pictures are stored once, and each sprite of the figure keeps one colour. <!-- A:TOOL-999u -->
A movement in both directions is one drawing and one call: `anim: "right: @6fps; left: right flip"`. <!-- A:TOOL-998b -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"ball", anim:"bounce: @10fps", svg:"<svg viewBox='0 0 24 21'><ellipse cx='12' cy='4' rx='4' ry='4' fill='#fff'><animate attributeName='cy' values='4;16;4' dur='1s' repeatCount='indefinite'/><animate attributeName='ry' values='4;4;2;4;4' keyTimes='0;.4;.5;.6;1' dur='1s' repeatCount='indefinite'/></ellipse></svg>"}` <!-- A:TOOL-999y -->

## Figures of several sprites

A drawing larger than 24x21 becomes one figure: an animated `svg` by its `viewBox`, `pixels` by their rows, a picture file by `cellWidth` and `cellHeight`, up to 192x210 pixels. The include file places and animates all its sprites, `bytes` and `cycles` in the answer say what that costs, and the preview shows each picture of the figure in one piece. <!-- A:TOOL-998e -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"orb", anim:"spin: @10fps", svg:"<svg viewBox='0 0 48 42'><g><animateTransform attributeName='transform' type='rotate' values='0 24 21;360 24 21' dur='1s' repeatCount='indefinite'/><circle cx='24' cy='21' r='18' fill='#6'/><path d='M24 4L30 21H18z' fill='#e'/></g></svg>"}`

Set `*=` to a multiple of 64, with all sprite data in the VIC bank of the screen, and include `orb.inc`. `jsr orb_init` once sets modes, colours and `$D015`. Then, once per video frame at raster line 251, write `orb_x` (2 bytes, 24 is the left edge, negative values allowed) and `orb_y`, `ldx #orb_anim_spin`, `jsr orb_animate`. That sets every position, `$D010`, the pointers and the colours that change; without an animation X is the number of the picture. `orb_first` is the first hardware sprite, `orb_pointers` the address of the sprite pointers; edit them in the file when they differ. Equal sprites are stored once.

Up to 8 sprites need no interrupt. Larger figures show at most 8 sprites on a raster line, 4 with an overlay, and a raster interrupt gives a hardware sprite its next piece below; `orb_init` turns that interrupt on and the timer interrupt of the KERNAL off. The change happens while the piece is invisible or while old and new data hold the same lines, so neither its exact moment nor a bad line tears the picture. With interrupts of your own, call `orb_event` when the line in `$D012` is reached. Only one figure of a program can use these interrupts at a time. Without interrupts, run the main loop with `sei`, or the KERNAL interrupt can make it miss line 251. <!-- A:TOOL-998d -->

## Sprite overlays

`overlay: true` puts a hires sprite with the outline over a multicolor sprite with the colours: lines one pixel wide, and three colours inside. The darkest colour of the drawing is the outline. Draw with single pixels, 24 to a sprite: in `svg` a dark `stroke` of 1.2 to 2 pixels around every shape; in `pixels` the outline character where the line runs. The fill goes on under the outline, so no gap shows. Each place takes two hardware sprites, and it works for animations and for figures of several sprites. <!-- A:TOOL-998f -->

`c64_graphics {op:"convert_sprites", outputDir:"art", name:"bird", overlay:true, svg:"<svg viewBox='0 0 24 21' stroke='#0' stroke-width='1.4'><path d='M3 11Q8 3 15 6L21 9L15 12Q10 19 3 11z' fill='#7'/><path d='M6 11Q10 8 13 11Q9 15 6 11z' fill='#8'/></svg>"}`

## Characters with sprite parts

For an opponent larger than sprites allow: one drawing, in which the body becomes characters and a map, and each `<g class='sprite' id='arm'>` becomes sprites at its place, animated by the elements inside it. `convert_tiles` returns one preview of the whole figure at up to 4 moments, and the number of sprites on the busiest line. What stands still belongs to the body, whose size is the `viewBox`, at most 320x200. <!-- A:TOOL-998g -->

`c64_graphics {op:"convert_tiles", outputDir:"art", name:"boss", anim:"arm: @12fps; eye: @6fps", svg:"<svg viewBox='0 0 96 80'><path d='M16 8h64v72H16z' fill='#5'/><g class='sprite' id='eye'><path d='M36 20h24v12H36z' fill='#1'/><path d='M40 22h8v8h-8z' fill='#2'><animateTransform attributeName='transform' type='translate' values='0 0;8 0;0 0' dur='1s' repeatCount='indefinite'/></path></g><g class='sprite' id='arm'><animateTransform attributeName='transform' type='rotate' values='-20 76 30;20 76 30;-20 76 30' dur='1s' repeatCount='indefinite'/><path d='M70 28h12v36H70z' fill='#d'/></g></svg>"}`

- A part with one colour is hires, with several multicolor; `class='sprite overlay'`, `'sprite hires'` or `'sprite multicolor'` decides it. All multicolor parts share two colours, and each sprite has one of its own. So leave colours that need not move, such as the white of an eye, to the body. A later group stands in front of an earlier one, and every sprite in front of the body.
- `anim` has the rate of each part, or one for all. A part that only moves (`translate`, `animateMotion`) goes at 25 steps per second unless you name a rate, and needs one picture.
- `pixels`: the body is one cell, and a heading with a place puts a cell on it, counted in characters of the drawing: `eye at 10,6:`, also `arm overlay at 20,4:`; `anim blink: eye shut @8` adds its other pictures. With several colours all cells have double-width pixels. <!-- A:TOOL-998i -->
- A picture file: `parts: "body 0,0 96x120; arm 96,0 24x42 x4 at 60,30 @8fps"` gives place and size in the picture, the number of pictures side by side, the place on the body and the rate. Without `body` the whole picture is the body, and each part is cut out where it stands. <!-- A:TOOL-998j -->

Set `*=` to a multiple of 2048 in the VIC bank and include `boss.inc`, which begins with the charset and the sprite data. `jsr boss_init` once, then `boss_col` and `boss_row` (the upper left character; the body must be whole on the screen) and `jsr boss_draw`; once per video frame at raster line 251 `jsr boss_animate` places and animates all parts. To move the body, `jsr boss_clear`, change the place, `jsr boss_draw`. `boss_arm_x` (2 bytes) and `boss_arm_y` move a part away from its place, and `boss_arm_bits` are its sprites in `$D015`, to hide an arm that was shot off. `boss_blank` is the empty character. With more than 8 sprites, parts share hardware sprites: then move and hide only the whole figure. <!-- A:TOOL-998h -->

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
`render_bitmap` converts any picture: each 8x8 cell gets the colours with the smallest perceptual error, a picture with more than 16 colours is dithered, and the closer of hires and multicolor is taken, or the closest mode, FLI included, for a `.prg` in `outputPath`; naming `format` `hires` or `multicolor` means, for a pixel image, no dither and background 0 unless you set them; `meanError` says how far the result is from the source. <!-- A:TOOL-999d -->
`dither: "diffusion"`, the default for such a picture, is followed by a search that changes the colours of each cell or line and its pixels together, against the error in CIELAB and OKLab after a blur in linear light. <!-- A:TOOL-997a --> It prefers colours near the source to a mix of distant ones, so that an even area looks calm. <!-- A:TOOL-997b --> A cell of one colour that the dithering shows in one colour stays so. <!-- A:TOOL-997d --> Stop when `quality` says that further calls do not get closer: your own converter has the same limits per cell and line. <!-- A:TOOL-997c -->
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

## Limits and checks

- Picture files are files or inline `svg`, not URLs, of at most 4096 by 4096 pixels, in the working directory, `~/.c64bridge` or the temp directory; `C64BRIDGE_ALLOWED_DIRS` adds directories. Graphics and charset memory spans must avoid `$D000-$DFFF` I/O.
- Upic works on Elite II and C64U only; U64 and Elite MK1 show an unverified picture, U2 cartridges are excluded. <!-- A:UPIC-010 -->
- Upic cannot be previewed on VICE (no turbo, no sub-slot timing): capture the video stream on `c64u`, and do not call `read_screen` or `read` while it runs, because REST memory access stalls the CPU through DMA. <!-- A:UPIC-093 A:UPIC-091 -->
- Check text with `c64_memory` `op: "read_screen"`, and a picture with `c64_graphics` `op: "capture_frame"` and `format: "png"` (C64U/U64 and VICE, not U2): `#captured-frames`. <!-- A:TOOL-106 -->
- An animated GIF comes from `op: "record"` on C64U/U64 and from `capture_sequence` with `gif` on VICE: `#captured-frames`.
