# 0033. A tune is a short score and one call

Date: 2027-01-01

Topic: Tools

Status: Accepted

## Context

The skill `sid-music` led agents to write a player of their own for a tune. For one song, Claude Opus 5.6 wrote a player of about 15,000 characters and its own programs to check it. `c64_sidsource compile` already turned a score into a program, but the skill described that only after 20 KB of text about other jobs. Most of the tokens of a tune were therefore code that the server already had.

Models that do not open the skill, such as GPT-6 Luna in Codex, guessed the fields of a score and needed one to three checks before the first valid one. A corrected score was also refused, because the program of the first call existed.

## Decision

- The first section of the skill `sid-music` is one call with a complete score. All other jobs with music and sound are in a document of their own, which an agent reads by section.
- The argument `sidsource` shows a small complete score in the tool listing. A test compiles it.
- `compile` replaces a program or game build that the running server process wrote and that nobody changed since. This extends [0031](0031-own-unchanged-files-are-replaced.md) to compiled music; every other existing file is refused as before.
- The score fixes the notation, not the music. The example is a starting point, and an agent can still write its own player when the user wants one.

Covers: `resource c64://sound/jobs`

## Consequences

- An agent that wants to keep an earlier version of a tune gives each version its own name.
- The small score takes about 200 bytes of the listing.
- The effect of the small score in the listing and of the replaced file is not measured yet.

## How it is checked

`test/musicInOneCall.test.mjs` on the branch `feat/graphics`. It also runs the program on VICE and checks that three voices sound while BASIC takes a command.

## Links

- [0026](0026-drawn-and-animated-graphics.md)
- [0031](0031-own-unchanged-files-are-replaced.md)
- [src/tools/sidsourceOperations.ts](../../src/tools/sidsourceOperations.ts)
