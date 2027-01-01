# 0024. Picture and sound results can be written to files, and render_bitmap takes a palette and FLI modes

Date: 2026-12-31

Topic: Tools

Status: Accepted

## Context

[PR #353](https://github.com/chrisgleissner/c64bridge/pull/353) (branch `feat/measured-benefit`) adds arguments and permitted values to the public interface. [0022](0022-new-interface-element-needs-a-record.md) demands an accepted record for them. The elements arrive with that pull request; until it is merged, `main` does not have them.

The maintainer accepted this record on 2026-12-31, after a summary of its elements and of the changed default:

> "Yes accept it."

## Decision

- The new arguments and values are optional. A call without them behaves as before, with one exception: `render_bitmap` without `palette` matches the colours of the screen of the active backend, where every backend matched one fixed colour table before. On `c64u` and `u2` the chosen colours can therefore differ.
- An existing file is not replaced without `overwrite`.
- The FLI modes are chosen without being named only for a `.prg` file.

Covers: `argument c64_graphics.capture_frame(outputPath)`
Covers: `argument c64_graphics.capture_frame(overwrite)`
Covers: `argument c64_sound.record_analyze(outputPath)`
Covers: `argument c64_sound.record_analyze(overwrite)`
Covers: `argument c64_graphics.render_bitmap(palette)`
Covers: `value c64_graphics.render_bitmap(palette)=vice`
Covers: `value c64_graphics.render_bitmap(palette)=ultimate64`
Covers: `value c64_graphics.render_bitmap(format)=fli`
Covers: `value c64_graphics.render_bitmap(format)=afli`
Covers: `value c64_graphics.render_bitmap(format)=auto`
Covers: `value c64_graphics.render_bitmap(fileFormat)=prg`
Covers: `value c64_graphics.capture_frame(area)=screen`
Covers: `value c64_graphics.capture_sequence(area)=screen`

## Consequences

- A picture or a recording can be kept as a file of the host; [0012](0012-host-files.md) applies to it.
- An FLI picture needs a viewer program that keeps the CPU busy while it shows.

## How it is checked

`test/publicInterface.test.mjs` checks that the elements are covered. The pull request brings `test/captureFrameFile.test.mjs`, `test/viceSoundRecording.test.mjs` and `test/vicConvert.test.mjs`, which test the conditions above.

## Links

- [src/tools/graphics.ts](../../src/tools/graphics.ts)
- [src/tools/audio.ts](../../src/tools/audio.ts)
- [0012](0012-host-files.md)
- [0022](0022-new-interface-element-needs-a-record.md)
