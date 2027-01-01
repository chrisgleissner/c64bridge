---
name: graphics-demo
description: Use when a C64 sprite, tile, font, PETSCII or picture, still or animated, is to be made, also as mere assembler data; drawn as text or SVG, with a preview. Also for screenshots of the C64 or VICE.
---

One call turns a drawing into C64 data and a preview; write no converter of your own.
Draw with `svg` at once: nothing to count, the preview is your draft. Change what is wrong and call again. `pixels` is for letters and small patterns.

| You want | Call of `c64_graphics` |
| --- | --- |
| a sprite | `{op:"convert_sprites", outputDir:"art", name:"hero", svg:"<svg viewBox='0 0 24 21'><ellipse cx='12' cy='12' rx='9' ry='8' fill='#5'/><rect x='8' y='9' width='2' height='3' fill='#1'/></svg>"}` |
| a few poses | the same with the poses side by side, each 24 wide: `viewBox='0 0 72 21'`, `<g id='body'>` repeated with `<use href='#body' x='24'/>`, and `anim:"1-3 @8fps"` |
| a movement | `{op:"convert_sprites", outputDir:"art", name:"ball", anim:"right: @10fps; left: right flip", svg:"<svg viewBox='0 0 24 21'><circle cx='5' cy='10' r='4' fill='#7'><animate attributeName='cx' values='5;19;5' dur='1s' repeatCount='indefinite'/></circle></svg>"}` |
| a figure of several sprites | the same with a larger viewBox, to `0 0 192 210`; the `.inc` places and animates it |
| a fine dark outline over colours | the same with `overlay:true` and shapes with `stroke='#0' stroke-width='1.4'` |
| a huge opponent with moving parts | `{op:"convert_tiles", outputDir:"art", name:"boss", svg:"<svg viewBox='0 0 96 80'><path d='M16 8h64v72H16z' fill='#5'/><g class='sprite' id='eye'>...</g></svg>"}`: groups become sprites with their `<animate>`, the rest characters |
| tiles, moving water, fire or lights | `{op:"convert_tiles", outputDir:"art", name:"land", pixels:"wall:\n11111111\n1...1...\n\nwater:\n..66....\n.6..6...\n\nanim flow: water left 2 @8fps"}` |
| a font | `{op:"convert_font", outputDir:"art", name:"font", style:"bold", pixels:"*:\n..11\n.1111"}`: the C64 font with `style` and your glyphs |
| text characters | `{op:"render_petscii_art", outputPath:"art/x.prg", svg:"..."}` in large flat shapes; `chars` for lettering and animation |
| a full picture or a photo | `{op:"render_bitmap", outputPath:"art/x.prg", svg:"<svg viewBox='0 0 320 200'>..."}` or `imagePath` |
| you make images | one picture with all poses, flat colours, wide gaps, then `{op:"convert_sprites", inputPath:"x.png", frames:4, fit:"auto", outputDir:"art", name:"x", anim:"1-4 @8fps"}` |

`pixels`: one character a pixel, `0`-`f` C64 colours, `.` transparent; short rows are filled. `.inc` has the data and the routine of an animation, to call once per frame.
Details when needed, one section at a time: `c64_rag {op:"docs", q:"c64://graphics/drawing#sprite-animations"}`; others are `#animated-svg`, `#figures-of-several-sprites`, `#characters-with-sprite-parts`, `#animated-characters`, `#petscii-animation`, `#pictures-of-an-image-generator`, `#bitmap-pictures`, `#editor-files`, `#motion-and-comparison`, `#captured-frames`.

What makes a drawing good:

- Look at the preview as a stranger: can the subject be named, and does nothing float loose or melt together?
- The outline carries a small figure. Enlarge the two or three features that tell it from others, and separate limbs, tools and body by gaps of a pixel.
- Three colours: body, shading, and eyes or light. The outer one must differ clearly from the background.
- In an animation the shape changes, not only the size: an explosion flashes, opens into a ring and breaks up; cloth, hair and legs move against the body.
- Thin lines need two pixels between them.

## Other work

- Screenshot: `c64_graphics {op:"capture_frame"}`; movement or flicker: `capture_sequence`, then `analyze_motion`.
- A moving demo or intro with raster effects: `.github/skills/assembly-program/SKILL.md`. Registers and palette: `c64://graphics/vic/spec`. Upic: `c64://ultimate/upic`.
- Ask before a reset that ends what is on the screen.
