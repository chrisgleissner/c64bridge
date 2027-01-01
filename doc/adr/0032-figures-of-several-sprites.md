# 0032. Figures of several sprites, outline sprites, and characters with sprite parts

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

[0026](0026-drawn-and-animated-graphics.md) makes sprites of 24x21 pixels. Games also have figures that are larger than one sprite, figures with a fine outline, and large opponents whose body is made of characters. Three techniques of C64 games cover them:

- A figure of several sprites side by side and one below another, where a raster interrupt uses a hardware sprite again further down.
- A hires sprite with the outline over a multicolor sprite with the fill.
- A body of characters with sprites for the parts that move.

The elements are on the branch `feat/graphics`; `main` does not have them.

## Decision

Covers: `argument c64_graphics.convert_tiles(parts)`

- `convert_sprites` draws a figure of up to 192x210 pixels. The size follows from the drawing, or from `cellWidth` and `cellHeight`. The include file places, animates and, where needed, multiplexes all its sprites.
- `overlay: true` makes two sprites for each place: a hires sprite in the darkest colour over a multicolor sprite. The editor SpritePad uses the word "overlay" for this.
- `convert_tiles` makes the body from characters. Groups of an `svg` with the class `sprite` become sprites on it. `parts` names the same for a picture file.
- No new operation is added. The three kinds are arguments of the operations that make sprites and tiles.
- A drawing that needs more than 8 sprites on one raster line is refused with the counts. The server does not drop or flicker sprites.

## Consequences

- At most 8 sprites on a line, or 4 places with `overlay`.
- One figure in a program can use the raster interrupts for multiplexing.
- With more than 8 sprites, the parts of an opponent cannot be moved or hidden one by one.
- The answer states the cycles of the routines. Measured values in real VICE were below the stated ones.

## How it is checked

`test/figures.test.mjs`, and in real VICE `test/figureOnScreen.test.mjs`, `test/figureOnScreenNtsc.test.mjs` and `test/compositeOnScreen.test.mjs`, on the branch `feat/graphics`.

## Links

- [0022](0022-new-interface-element-needs-a-record.md)
- [0026](0026-drawn-and-animated-graphics.md)
