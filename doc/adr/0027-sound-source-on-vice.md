# 0027. Sound analysis on VICE records the sound of VICE

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

On VICE, `c64_sound` `record_analyze` and `analyze` recorded the microphone of the computer. They needed PortAudio and audible loudspeakers, and a room or another program could change the verdict. [0024](0024-arguments-for-pictures-and-recordings.md) covers the arguments of these operations and says that a call without them behaves as before. It does not name this change of the source, which the review of pull request #353 found.

The maintainer accepted this record on 2027-01-01:

> "yes to all records"

## Decision

- With VICE as the backend, `record_analyze` and `analyze` record the samples that VICE computes.
- The Ultimate II, which has no audio stream, still uses the microphone. The C64 Ultimate and the Ultimate 64 still use their audio stream.
- There is no argument for the old source.

## Consequences

- The result depends only on the program, and no audio hardware is needed.
- A caller who used VICE as the backend to measure something else through the microphone can no longer do so. The change is listed under "Breaking Changes".
- This is a further exception to the sentence in 0024 that a call without new arguments behaves as before.

## How it is checked

`test/viceSoundRecording.test.mjs`.

## Links

- [src/c64Client.ts](../../src/c64Client.ts)
- [0010](0010-old-names-keep-working.md)
- [0024](0024-arguments-for-pictures-and-recordings.md)
