# 0001. C64 Bridge gives a measurable benefit over work without it

Date: 2026-12-31

Topic: Direction

Status: Accepted

## Context

The maintainer, 2026-12-31 (spelling unchanged):

> "You are an expert in creating MCP servers that are truly useful in a) ensuring work gets done faster b) gets done better (based on independent review) c) uses less tokens. In other words, with a variety of different models, using the MCP server must have demonstrable, measurable benefits compared with not usin it - even with the strongest model such as currently Opus 5.6."

> "It is important that the benefits of using C64 Bridge (compared to not using it, and just relying on a frontier model such as Opus 5.6) are undeniable and fact-proven. Any issues you find which indicate bugs / limitations in C64 Bridge, or which undermine its reason of existence, address them."

> "[...] it must follow best practices for MCP servers"

On VICE:

> "there must be a real, measurable, and very extensive benefit of using C64 Bridge with VICE compared to using it directly, both in terms of drastically reduced token use, speed of discovering fixing faults, and overall quality of the result"

## Decision

- Work with C64 Bridge is faster, better by independent review, and uses fewer tokens than the same work without it.
- This is measured with a variety of models, the strongest available one included.
- With VICE the benefit is "very extensive" compared to the direct use of VICE: tokens, speed of finding and fixing faults, quality of the result.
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
