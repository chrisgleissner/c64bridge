# 0029. Tile sheets of an image generator, a reference for drawing, and common wrong names

Date: 2027-01-01

Topic: Tools

Status: Proposed

## Context

[0026](0026-drawn-and-animated-graphics.md) gives `convert_sprites` arguments for pictures of an image generator. `convert_tiles` has the same need: a generated sheet of tiles has no exact cells. In trials, models also sent calls whose meaning was clear but whose names or spelling the operation refused, and each refusal cost another call. The maintainer asked:

> "ensure that an LLM, be it an OpenAI or an Anthropic-based LLM, or maybe an LLM from a third-party provider, fully understands how to use the new graphics-related tools."

The elements are on the branch `feat/graphics`; `main` does not have them.

## Decision

Covers: `argument c64_graphics.convert_tiles(fit)`
Covers: `argument c64_graphics.convert_tiles(frames)`
Covers: `value c64_graphics.convert_tiles(fit)=auto`
Covers: `resource c64://graphics/drawing`

- `convert_tiles` finds the tiles of a generated sheet: `frames` is their number, `fit` says that the picture has no exact cells.
- `c64://graphics/drawing` has the formats, limits and results of the drawing operations. The skill `graphics-demo` keeps one example call for each job, because a client loads a skill as a whole.
- Without `tileWidth` and `tileHeight`, the size of the tiles follows from the drawing.
- `inputPath` and `imagePath`, and `mode` and `format`, are read as the name that the operation has. `multicolour` is read as `multicolor`.
- `true` is read as the usual value of `dither` and `anim`.
- A call with only `op`, or with `op: "help"`, returns the help of the operation or tool when the operation needs arguments.
- Rows of pixels that are one or two characters too long are cut with a warning. Multicolor rows drawn with single pixels are joined in pairs.
- The accepted alternatives are not listed in the tool descriptions. There is one documented name for each argument.

## Consequences

- Fewer calls are refused. The effect on the tokens of a client is unmeasured in a complete series.
- A reader of a call can meet two names for one argument.
- [0009](0009-results-state-what-happened.md) says that the server does not guess. A name or spelling is therefore accepted only when it has one possible meaning for the operation, and a change of the drawing itself (cut rows) is stated in the answer.

## How it is checked

`test/generatedTiles.test.mjs` and `test/forgivingCalls.test.mjs`.

## Links

- [src/tools/graphicsConvert.ts](../../src/tools/graphicsConvert.ts)
- [src/tools/toolHelp.ts](../../src/tools/toolHelp.ts)
- [0006](0006-grouped-tools-one-way-per-job.md)
- [0026](0026-drawn-and-animated-graphics.md)
