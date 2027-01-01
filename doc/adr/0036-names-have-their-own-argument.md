# 0036. Names of finished pictures have an argument of their own

Date: 2027-01-02

Topic: Tools

Status: Accepted

## Context

[0034](0034-pictures-by-name.md) and [0035](0035-lists-of-names-draw-what-they-know.md) let a caller name finished pictures, in the argument `svg`. In trials GPT-6 Luna read the name of that argument as a demand for markup. It wrote SVG for things that the server has finished, which cost more than working without the server. Opus 5.6 and Haiku 5.5 used names, but only after they had read the skill.

An argument name is the one text that every client shows with each call, so it must say what the argument takes.

The colour behind a sprite in the preview was fixed. A sprite with a dark outline can be invisible on the background of the caller's game, although its data is right.

## Decision

- `convert_sprites` and `convert_tiles` take names in `draw`. A list in `draw` can also hold `<svg>` markup, as in 0035.
- `svg` still accepts names, so that existing calls work. The listing, the skill and the examples show names in `draw` only.
- A model often writes the whole request into the list. Sentences that give an order and phrases of several words about the look, such as "transparent background", are not names. The answer field `ignored` repeats them, so that nothing is dropped without notice. A single unknown word stays in `missing`.
- `background` of `convert_sprites` sets the colour behind the sprites in the preview. It does not change the data.

Covers: `argument c64_graphics.convert_sprites(draw)`
Covers: `argument c64_graphics.convert_tiles(draw)`
Covers: `argument c64_graphics.convert_sprites(background)`

This corrects one point of 0034: the argument that names stand in. The rest of 0034 and 0035 stays.

## Consequences

- Two arguments take a list of names. The help has to say which one to prefer.
- In one series of eight requests after the change, GPT-6 Luna paid 14% less than without the server; in the series before, 74% more. The requests differed and other faults were fixed between the two, so the share of this change is not known.

## How it is checked

On the branch `feat/graphics`: `test/namesFirst.test.mjs` for names in `draw` and for the help that begins with them, and `test/toolListingText.test.mjs` for the listing.

## Links

- [0034](0034-pictures-by-name.md)
- [0035](0035-lists-of-names-draw-what-they-know.md)
