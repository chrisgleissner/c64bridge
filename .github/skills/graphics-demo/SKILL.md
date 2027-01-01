---
name: graphics-demo
description: Use when a C64 sprite, tile, font, PETSCII or picture, still or animated, is to be made, also as mere assembler data; by name, as SVG or text, with a preview. Also for screenshots of the C64 or VICE.
---

The server has finished pictures; take one by name first: animals, monsters, people, vehicles, items, food, buildings, terrain. Draw the rest with `svg` shapes, and look at the preview. `pixels` is for letters and patterns.

| You want | Call of `c64_graphics` |
| --- | --- |
| sprites by name | `{op:"convert_sprites", outputDir:"art", name:"foes", svg:"snail, angry dragon, key #7"}`: one each; a word before the name picks a version |
| one that walks both ways | `svg:"dog", anim:"right: walk @8fps; left: right flip"`; also run, swim, flap, hop, bob, sway, wave, flicker, pulse, spin, turn; your own `<svg>` too <!-- A:TOOL-997e --> |
| a picture in your own scene | `<use href='owl' x='4' y='0' width='16' height='14'/>` among the shapes |
| your own shapes | `svg:"<svg viewBox='0 0 24 21'><ellipse cx='12' cy='12' rx='9' ry='8' fill='#5'/></svg>"` |
| a few poses | shapes side by side, each pose 24 wide: `viewBox='0 0 72 21'`, `anim:"1-3 @8fps"` |
| a movement of shapes | `anim:"right: @10fps; left: right flip", svg:"<svg viewBox='0 0 24 21'><circle cx='5' cy='10' r='4' fill='#7'><animate attributeName='cx' values='5;19;5' dur='1s' repeatCount='indefinite'/></circle></svg>"` |
| a figure of several sprites | `"dragon 48x42"` or a larger viewBox, to `0 0 192 210`; the `.inc` places and animates it |
| a fine dark outline | `overlay:true`; your shapes with `stroke='#0' stroke-width='1.4'` |
| a huge opponent with moving parts | `{op:"convert_tiles", outputDir:"art", name:"boss", svg:"<svg viewBox='0 0 96 80'><path d='M16 8h64v72H16z' fill='#5'/><g class='sprite' id='eye'>...</g></svg>"}`: groups become sprites with their `<animate>`, the rest characters |
| tiles, moving water, fire or lights | `{op:"convert_tiles", outputDir:"art", name:"land", svg:"grass, animated water, mossy brick, tree"}` (16x16), or `pixels:"sea:\n..66....\n\nanim flow: sea left 2 @8fps"` |
| a font | `{op:"convert_font", outputDir:"art", name:"font", style:"bold", pixels:"*:\n..11\n.1111"}`: the C64 font with `style` and your glyphs |
| text characters | `{op:"render_petscii_art", outputPath:"art/x.prg", svg:"..."}` in large flat shapes; `chars` for lettering and animation |
| a full picture or a photo | `{op:"render_bitmap", outputPath:"art/x.prg", svg:"<svg viewBox='0 0 320 200'>..."}` or `imagePath` |
| you make images | all poses in one picture, wide gaps, then `{op:"convert_sprites", inputPath:"x.png", frames:4, fit:"auto", outputDir:"art", name:"x", anim:"1-4 @8fps"}` |

`pixels`: one character a pixel, `0`-`f` C64 colours, `.` transparent; short rows are filled. `.inc` has the data and the routine of an animation, to call once per frame.
Details, one section at a time: `c64_rag {op:"docs", q:"c64://graphics/drawing#sprite-animations"}`; others are `#animated-svg`, `#figures-of-several-sprites`, `#characters-with-sprite-parts`, `#animated-characters`, `#petscii-animation`, `#pictures-of-an-image-generator`, `#bitmap-pictures`, `#editor-files`, `#motion-and-comparison`, `#captured-frames`.

What makes a drawing good:

- As a stranger, can you name the subject?
- The outline carries a small figure. Enlarge what tells it from others, and separate limbs, tools and body by gaps of a pixel.
- Three colours: body, shading, eyes. The outer one differs clearly from the background.
- In an animation the shape changes, not only the size; cloth, hair and legs move against the body.
- Thin lines need two pixels between them.

## Other work

- Screenshot: `c64_graphics {op:"capture_frame"}`; movement or flicker: `capture_sequence`, then `analyze_motion`.
- A moving demo or intro with raster effects: `.github/skills/assembly-program/SKILL.md`. Registers and palette: `c64://graphics/vic/spec`. Upic: `c64://ultimate/upic`.
- Ask before a reset that ends a running program.
