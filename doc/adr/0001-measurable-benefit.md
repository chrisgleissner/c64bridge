# 0001. C64 Bridge gives a measurable benefit over work without it

Date: 2026-12-31

Topic: Direction

Status: Accepted

## Context

An agent can work with the C64 without this server: it can start VICE, assemble and read files itself. The server adds tool descriptions and results to the context of the agent, and both cost tokens on every request. It is therefore only worth installing when the whole job becomes faster, better and cheaper, also for a strong model that already knows the C64 well.

VICE is where this matters most. An agent can use the emulator directly, so the server competes there with a working alternative. On Ultimate hardware it also provides access that the agent would have to build first.

## Decision

- Work with C64 Bridge is faster, better by independent review, and uses fewer tokens than the same work without it.
- This is measured with a variety of models, the strongest available one included.
- With VICE the benefit is large compared to the direct use of VICE: far fewer tokens, faster finding and fixing of faults, and a better result.
- A fault or limit that undermines the benefit is fixed.
- The server follows best practices for MCP servers.

## Consequences

- The statement names no numeric limits. [0003](0003-limits-of-the-benefit.md) proposes them.
- What is not met yet is listed in the [overview](README.md#not-met-yet).

## How it is checked

No test enforces it. The byte limits in [0007](0007-small-tool-listing.md) and [0008](0008-short-text-results.md) limit two sources of tokens; they do not measure the benefit. The comparison and its neutral review ([0021](0021-neutral-review.md)) decide.

## Links

- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [src/tools/listingText.ts](../../src/tools/listingText.ts)
- [src/mcp/resultLimit.ts](../../src/mcp/resultLimit.ts)
