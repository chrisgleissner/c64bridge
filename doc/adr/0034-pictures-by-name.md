# 0034. A drawing can be given by name

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

When a model draws a sprite, it writes shapes or rows of pixels. In trials this was the largest part of its output, and weaker models produced drawings that reviewers could not recognise. Many subjects of games, such as a dragon, a key or a ship, exist as vector pictures under licences that permit redistribution. A server that holds such pictures can reduce them to C64 pixels itself, so that the model writes only the name.

A picture set can also do harm. Its licence can bind the program of a user, a fixed set can make all games look alike, and every picture adds to the package that each user installs.

## Decision

- `svg` accepts names instead of markup, for example `snail` or `angry dragon`. An adjective selects a version that looks different; each adjective describes what is visible. `<use href="name">` places a named picture among own shapes.
- `anim` accepts movements for a named picture. The server moves the large picture and reduces each step, and does not shift finished pixels.
- Names are an offer. Own shapes, pixels and image files work as before, and no document tells a model to prefer a named picture over a style that the user asked for.
- An unknown name is refused with the nearest names. An unknown adjective gives the default picture, and the answer names the versions that exist.
- A picture is packed only when the source repository, at a recorded commit, has a licence that permits redistribution and use in programs of users. The licence text is in the package. Sets with a share-alike duty, logos and brands are not packed.
- When a licence asks for credit, the answer and the generated file name the author.

## Consequences

- The pack takes about 212 KB of the package. Pictures that look the same at C64 size are left out.
- A user who publishes a program with a picture of Game Icons has to name its author. Fluent Emoji and Noto Emoji ask for no such credit in the program.
- Pictures of Game Icons have one colour only.
- The effect on tokens, time and quality is not measured yet.

## How it is checked

`test/namedPictures.test.mjs` on the branch `feat/graphics`. It fails when a set has no source, licence or licence text, and when a picture with a credit duty has no author. That an adjective is true of its picture depends on review.

## Links

- [0026](0026-drawn-and-animated-graphics.md)
- [0018](0018-few-runtime-dependencies.md)
- [0002](0002-scope-of-the-product.md)
