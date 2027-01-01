# 0028. render_bitmap matches colours by perceived distance

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

`render_bitmap` took, for every pixel, the C64 colour with the smallest distance of the red, green and blue values. This distance differs from what the eye sees: a pure red (250, 0, 0) became orange (index 8). [0024](0024-arguments-for-pictures-and-recordings.md) says that a call without the new arguments behaves as before, with the palette as the one exception. The review of pull request #353 found that this change is not named there.

The maintainer accepted this record on 2027-01-01:

> "yes to all records"

## Decision

`render_bitmap` compares colours in a perceptual colour space, in all formats, also when `format` is `hires` or `multicolor`. There is no argument for the old distance.

## Consequences

- The same call can give another picture than before. The pure red becomes light red (index 10).
- In the test pictures of `test/vicConvert.test.mjs` the mean perceptual error fell. Each test names the old and the new value.
- The change is listed under "Breaking Changes". It is a further exception to the sentence in 0024.

## How it is checked

`test/vicConvert.test.mjs` and `test/gd2ConvertTilesBitmap.test.mjs`.

## Links

- [src/vicConvert.ts](../../src/vicConvert.ts)
- [0010](0010-old-names-keep-working.md)
- [0024](0024-arguments-for-pictures-and-recordings.md)
