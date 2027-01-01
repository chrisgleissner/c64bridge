---
name: graphics-demo
description: Use when a C64 sprite, tile, font, PETSCII or picture, still or animated, is to be made, also as mere assembler data; drawn as text or SVG, with a preview. Also for screenshots of the C64 or VICE.
---

One call turns a drawing into C64 data and returns a preview. Write only the drawing, no converter of your own.

| You want | Call of `c64_graphics` |
| --- | --- |
| a sprite, or a few poses | `{op:"convert_sprites", mode:"multicolor", outputDir:"art", name:"hero", pixels:"a:\n....11\n..2222\n\nb = a:\n2: .22222\n\nanim walk: a b @8fps\nanim left: walk flip"}` |
| a movement with any number of pictures | `{op:"convert_sprites", outputDir:"art", name:"ball", anim:"right: @10fps; left: right flip", svg:"<svg viewBox='0 0 24 21'><circle cx='5' cy='10' r='4' fill='#7'><animate attributeName='cx' values='5;19;5' dur='1s' repeatCount='indefinite'/></circle></svg>"}` |
| a figure larger than a sprite, to 192x210 pixels | `{op:"convert_sprites", outputDir:"art", name:"orb", svg:"<svg viewBox='0 0 48 42'><circle cx='24' cy='21' r='18' fill='#6'/></svg>"}`; the `.inc` places and animates all its sprites |
| a fine dark outline over colours | `{op:"convert_sprites", overlay:true, outputDir:"art", name:"bird", svg:"<svg viewBox='0 0 24 21' stroke='#0' stroke-width='1.4'><path d='M3 11Q8 3 21 9Q10 19 3 11z' fill='#7'/></svg>"}` |
| a huge opponent with moving parts | `{op:"convert_tiles", outputDir:"art", name:"boss", svg:"<svg viewBox='0 0 96 80'><path d='M16 8h64v72H16z' fill='#5'/><g class='sprite' id='eye'><path d='M36 20h9v9h-9z' fill='#1'><animateTransform attributeName='transform' type='translate' values='0 0;9 0;0 0' dur='1s' repeatCount='indefinite'/></path></g></svg>"}`: the groups become sprites with their `<animate>`, the rest characters |
| tiles, moving water, fire or lights | `{op:"convert_tiles", outputDir:"art", name:"land", pixels:"wall:\n11111111\n1...1...\n\nwater:\n..66....\n.6..6...\n\nanim flow: water left 2 @8fps"}` |
| a font | `{op:"convert_font", outputDir:"art", name:"font", style:"bold", pixels:"*:\n..11\n.1111"}`: the C64 font, changed by `style` and your glyphs |
| a figure or scene of text characters | `{op:"render_petscii_art", outputPath:"art/x.prg", svg:"..."}` in large flat shapes; `chars` for lettering, small figures and animation |
| a full picture or a photo | `{op:"render_bitmap", outputPath:"art/x.prg", svg:"<svg viewBox='0 0 320 200'>..."}` or `imagePath` |
| a detailed figure, and you can make images | one picture with all poses, flat colours and wide gaps, then `{op:"convert_sprites", inputPath:"x.png", frames:4, fit:"auto", outputDir:"art", name:"x", anim:"1-4 @8fps"}` |

`pixels`: one character a pixel, `0`-`f` C64 colours, `.` transparent, at most 24 a row for a sprite, 12 in multicolor. `.inc` has the data and, for an animation, the routine to call once per frame.
Details only when you need them, one section at a time: `c64_rag {op:"docs", q:"c64://graphics/drawing#sprite-animations"}`; others are `#animated-svg`, `#figures-of-several-sprites`, `#sprite-overlays`, `#characters-with-sprite-parts`, `#animated-characters`, `#petscii-animation`, `#pictures-of-an-image-generator`, `#bitmap-pictures`, `#editor-files`, `#motion-and-comparison`, `#captured-frames`.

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
