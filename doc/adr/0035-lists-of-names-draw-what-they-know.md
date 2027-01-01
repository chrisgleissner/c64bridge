# 0035. A list of names draws what it knows, and materials and own drawings get the same treatment

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

[0034](0034-pictures-by-name.md) refuses a call when one name is unknown. In trials a list of six names for background tiles was refused because of the one word "sand". The model then drew all six tiles itself, which cost about as much as working without the server. A list is most useful when it is long, and a long list is the one most likely to hold an unknown name.

Two more gaps had the same effect. Sand, water, brick and other ground have no picture in the sets, although every game needs them. And a movement such as `walk` was open to named pictures only, so that a model with a drawing of its own had to draw each step.

## Decision

- A list draws every name that it knows and writes the files of these. The answer field `missing` gives the other names, the nearest known names for each and the call that adds them. A call in which no name is known is still refused.
- Names and `<svg>` markup can stand in one list.
- The server draws common materials itself, from its own code and without a foreign picture. They join without a seam. In tiles a word such as `water` means the material, in sprites the thing.
- The movements of `anim` also bend a drawing of the caller.
- Pictures with one ink get a light and a dark tone in multicolor, so that they can stand beside coloured pictures.

This corrects two points of 0034: the refusal of an unknown name in a list, and the single colour of pictures from Game Icons. The rest of 0034 stays.

## Consequences

- A caller that ignores `missing` has fewer pictures than names. The files hold only what the answer lists.
- A background in the caller's own markup moves together with the figure.
- Tiles in one set share two colours, so that highlights of some materials become grey beside others.
- The effect on tokens, time and quality is not measured yet.

## How it is checked

On the branch `feat/graphics`: `test/namedPictures.test.mjs` for lists, `test/materials.test.mjs` for materials that join without a seam, and `test/ownMovements.test.mjs` for movements of own drawings.

## Links

- [0026](0026-drawn-and-animated-graphics.md)
- [0034](0034-pictures-by-name.md)
