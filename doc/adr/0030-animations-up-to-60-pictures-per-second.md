# 0030. Animations have 1 to 60 pictures per second

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

[0026](0026-drawn-and-animated-graphics.md) names 1 to 50 pictures per second, the number of video frames that PAL shows. NTSC shows 60. An animation for NTSC can therefore use 60, and the limit of 50 would refuse it.

## Decision

- The rate in `anim` is 1 to 60 pictures per second. This replaces the limit of 50 in 0026; the rest of 0026 stays.
- An animation lasts the same time on PAL and NTSC. Above 50 pictures per second PAL skips pictures.
- A routine that writes only the changes between two pictures also writes the changes of a skipped one, so that the picture on the screen is complete.

## Consequences

- The step routine takes at most 195 cycles above 50 pictures per second, and 95 cycles up to 50.
- A PETSCII animation above 50 pictures per second can write two steps in one video frame on PAL. The answer states the cycles for that.

## How it is checked

`test/playback.test.mjs`, `test/svgAnimation.test.mjs`, and in real VICE `test/petsciiOnScreen.test.mjs`.

## Links

- [src/tools/graphicsConvert.ts](../../src/tools/graphicsConvert.ts)
- [0022](0022-new-interface-element-needs-a-record.md)
- [0026](0026-drawn-and-animated-graphics.md)
