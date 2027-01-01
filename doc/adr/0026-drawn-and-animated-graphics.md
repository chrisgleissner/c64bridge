# 0026. Graphics operations take drawings and animations

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

A client that is asked for a sprite, a character set, tiles or a picture, without a source file, writes a drawing program first, because the operations take only pixel images. The maintainer asked:

> "Création of C64 images in all of their variations, hires, hires multicolour, petscii etc as well as sprites and charsets needs to become much cheaper token wise"

> "an LLM should be able to create 50 small images for a 1-second animation, or also just 10 small images for a 1-second animation [...] both for LLMs that create images, such as the OpenAI models, or those that don't."

[0022](0022-new-interface-element-needs-a-record.md) demands an accepted record for a new element of the interface. The elements are on the branch `feat/graphics`; `main` does not have them. Their effect on the tokens of a client is unmeasured.

The maintainer accepted this record on 2027-01-01:

> "yes to all records"

## Decision

No new tool and no new operation. The existing operations get these arguments:

| Operations of `c64_graphics` | Arguments | Purpose |
| --- | --- | --- |
| `convert_sprites`, `convert_tiles`, `convert_font`, `render_bitmap`, `render_petscii_art` | `svg`, `pixels`, `mirror`, `preview` | a drawing as SVG or as rows of colour digits, its mirrored half, and a small picture of the result |
| `convert_sprites`, `convert_tiles` | `anim` | name, picture rate and order of an animation, 1 to 50 pictures per second |
| `convert_sprites` | `fit`, `frames`, `count`, `movement`, `inputPaths` | pictures of an image generator: find the figures, choose some, keep or table their movement |
| `convert_tiles` | `animation` | animate by rewriting characters or by switching character sets |
| `convert_font` | `style` | the C64 font changed as a whole, as the base of a character set |
| `render_petscii_art` | `chars`, `imagePath`, `outputPath`, `overwrite` | PETSCII characters as text, a picture file, and a program as output |

- Arguments that were required and have a default now are optional: `inputPath`, `outputDir`, `name`, and the mode of sprites and tiles. Calls that give them behave as before.
- `inputPath` and `imagePath` also take `.svg` and `.txt` files of a drawing.
- The server computes the pictures of an animated SVG (`animate`, `animateTransform`, `animateMotion`, `set`). What it cannot compute is refused by name.
- An animation comes with a routine in assembly that the program calls once per video frame.
- A drawing cannot read files or the network.
- `c64_rag` `docs` with a `c64://` address as `q` returns that document, for clients that cannot read resources.
- `@resvg/resvg-wasm` renders SVG. It is loaded only for SVG.

Covers: `argument c64_graphics.convert_font(mirror)`
Covers: `argument c64_graphics.convert_font(pixels)`
Covers: `argument c64_graphics.convert_font(preview)`
Covers: `argument c64_graphics.convert_font(style)`
Covers: `argument c64_graphics.convert_font(svg)`
Covers: `argument c64_graphics.convert_sprites(anim)`
Covers: `argument c64_graphics.convert_sprites(count)`
Covers: `argument c64_graphics.convert_sprites(fit)`
Covers: `argument c64_graphics.convert_sprites(frames)`
Covers: `argument c64_graphics.convert_sprites(inputPaths)`
Covers: `argument c64_graphics.convert_sprites(mirror)`
Covers: `argument c64_graphics.convert_sprites(movement)`
Covers: `argument c64_graphics.convert_sprites(pixels)`
Covers: `argument c64_graphics.convert_sprites(preview)`
Covers: `argument c64_graphics.convert_sprites(svg)`
Covers: `argument c64_graphics.convert_tiles(anim)`
Covers: `argument c64_graphics.convert_tiles(animation)`
Covers: `argument c64_graphics.convert_tiles(mirror)`
Covers: `argument c64_graphics.convert_tiles(pixels)`
Covers: `argument c64_graphics.convert_tiles(preview)`
Covers: `argument c64_graphics.convert_tiles(svg)`
Covers: `argument c64_graphics.render_bitmap(mirror)`
Covers: `argument c64_graphics.render_bitmap(pixels)`
Covers: `argument c64_graphics.render_bitmap(preview)`
Covers: `argument c64_graphics.render_bitmap(svg)`
Covers: `argument c64_graphics.render_petscii_art(chars)`
Covers: `argument c64_graphics.render_petscii_art(imagePath)`
Covers: `argument c64_graphics.render_petscii_art(mirror)`
Covers: `argument c64_graphics.render_petscii_art(outputPath)`
Covers: `argument c64_graphics.render_petscii_art(overwrite)`
Covers: `argument c64_graphics.render_petscii_art(pixels)`
Covers: `argument c64_graphics.render_petscii_art(preview)`
Covers: `argument c64_graphics.render_petscii_art(svg)`
Covers: `dependency @resvg/resvg-wasm`
Covers: `value c64_graphics.convert_font(mirror)=x`
Covers: `value c64_graphics.convert_font(style)=bold`
Covers: `value c64_graphics.convert_font(style)=double`
Covers: `value c64_graphics.convert_font(style)=italic`
Covers: `value c64_graphics.convert_font(style)=outline`
Covers: `value c64_graphics.convert_font(style)=shadow`
Covers: `value c64_graphics.convert_sprites(fit)=1x1`
Covers: `value c64_graphics.convert_sprites(fit)=1x2`
Covers: `value c64_graphics.convert_sprites(fit)=2x1`
Covers: `value c64_graphics.convert_sprites(fit)=2x2`
Covers: `value c64_graphics.convert_sprites(fit)=auto`
Covers: `value c64_graphics.convert_sprites(mirror)=x`
Covers: `value c64_graphics.convert_sprites(movement)=keep`
Covers: `value c64_graphics.convert_sprites(movement)=table`
Covers: `value c64_graphics.convert_tiles(animation)=chars`
Covers: `value c64_graphics.convert_tiles(animation)=sets`
Covers: `value c64_graphics.convert_tiles(mirror)=x`
Covers: `value c64_graphics.render_bitmap(mirror)=x`
Covers: `value c64_graphics.render_petscii_art(mirror)=x`

## Consequences

- The installation grows by about 2.5 MB.
- The descriptions of `c64_graphics` grow. The byte limits of [0007](0007-small-tool-listing.md) stay as they are.
- Text in an SVG uses the font of the C64, in capitals.
- Pictures of an image generator give good sprites when they are pixel art with flat colours. Smooth or photorealistic pictures give poor ones.

## How it is checked

`test/drawingSources.test.mjs`, `test/svgPicture.test.mjs`, `test/svgAnimation.test.mjs`, `test/petsciiAnimation.test.mjs`, `test/generatedImage.test.mjs`, `test/playback.test.mjs`, `test/ragReadsDocuments.test.mjs`, and in real VICE `test/animationOnScreen.test.mjs` and `test/petsciiOnScreen.test.mjs`.

## Links

- [src/tools/graphicsConvert.ts](../../src/tools/graphicsConvert.ts)
- [src/tools/graphics.ts](../../src/tools/graphics.ts)
- [0022](0022-new-interface-element-needs-a-record.md)
- [0023](0023-caller-code-without-rights.md)
