---
name: graphics-demo
description: Use when a C64 sprite, tile, font, PETSCII or picture, still or animated, is to be made, also as mere assembler data; drawn as text or SVG, with a preview. Also for screenshots of the C64 or VICE.
---

One call turns a drawing into C64 data and returns a preview. Write only the drawing, no converter of your own.
Draw with `svg`, straight into the call: shapes need no counting of columns. The preview is your draft, so do not lay the picture out before the call; look, change what is wrong, and call again with `overwrite:true`. `pixels` is for letters, for patterns of a few pixels, and for exact single pixels.

| You want | Call of `c64_graphics` |
| --- | --- |
| a sprite | `{op:"convert_sprites", mode:"multicolor", outputDir:"art", name:"hero", svg:"<svg viewBox='0 0 24 21'><ellipse cx='12' cy='12' rx='9' ry='8' fill='#5'/><rect x='8' y='9' width='2' height='3' fill='#1'/></svg>"}` |
| a few poses | the same with the poses side by side, each 24 wide: `viewBox='0 0 72 21'`, `<g id='body'>` drawn once and repeated with `<use href='#body' x='24'/>`, and `anim:"1-3 @8fps"` |
| a movement with any number of pictures | `{op:"convert_sprites", outputDir:"art", name:"ball", anim:"right: @10fps; left: right flip", svg:"<svg viewBox='0 0 24 21'><circle cx='5' cy='10' r='4' fill='#7'><animate attributeName='cx' values='5;19;5' dur='1s' repeatCount='indefinite'/></circle></svg>"}` |
| tiles, moving water, fire or lights | `{op:"convert_tiles", outputDir:"art", name:"land", pixels:"wall:\n11111111\n1...1...\n\nwater:\n..66....\n.6..6...\n\nanim flow: water left 2 @8fps"}` |
| a font | `{op:"convert_font", outputDir:"art", name:"font", style:"bold", pixels:"*:\n..11\n.1111"}`: the C64 font, changed by `style` and your glyphs |
| a figure or scene of text characters | `{op:"render_petscii_art", outputPath:"art/x.prg", svg:"..."}` in large flat shapes; `chars` for lettering, small figures and animation |
| a full picture or a photo | `{op:"render_bitmap", outputPath:"art/x.prg", svg:"<svg viewBox='0 0 320 200'>..."}` or `imagePath` |
| a detailed figure, and you can make images | one picture with all poses, flat colours and wide gaps, then `{op:"convert_sprites", inputPath:"x.png", frames:4, fit:"auto", outputDir:"art", name:"x", anim:"1-4 @8fps"}` |

`pixels`: one character a pixel, `0`-`f` C64 colours, `.` transparent, at most 24 a row for a sprite, 12 in multicolor; short rows are filled, so do not count. `.inc` has the data and, for an animation, the routine to call once per frame.
Details only when you need them, one section at a time: `c64_rag {op:"docs", q:"c64://graphics/drawing#sprite-animations"}`; others are `#animated-svg`, `#animated-characters`, `#petscii-animation`, `#pictures-of-an-image-generator`, `#bitmap-pictures`, `#editor-files`, `#motion-and-comparison`, `#captured-frames`.

What makes a drawing good:

- Look at the preview as a stranger would: can the subject be named, and does nothing float loose or melt together? If not, correct that part and call once more.
- The outline carries a small figure. Give it the two or three features that tell it from others, larger than in nature, and let gaps of at least one pixel separate limbs, tools and body.
- Use the colours that the mode allows: a body colour, a lighter or darker one for shading, and one for eyes or light. The colour next to the background must differ clearly from it.
- In an animation every picture changes the shape, not only the size: an explosion flashes, opens into a ring and breaks into pieces; cloth, hair and legs move against the body.
- Lines of one pixel need two pixels between them, or they fill up to an area.

## Other work

- Screenshot: `c64_graphics {op:"capture_frame"}`; movement or flicker: `capture_sequence`, then `analyze_motion`.
- A moving demo or intro with raster effects: `.github/skills/assembly-program/SKILL.md`. Registers and palette: `c64://graphics/vic/spec`. Upic: `c64://ultimate/upic`.
- Ask before a reset that would end what the user has on the screen.
