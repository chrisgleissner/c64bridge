# 0005. One interface serves C64 Ultimate, Ultimate II and VICE, and every operation declares its backends

Date: 2026-12-31

Topic: Tools

Status: Accepted

## Context

The server controls three kinds of target: `c64u` (C64 Ultimate, Ultimate 64), `u2` (Ultimate II family) and `vice`. They differ in what they can do; for example, a U2 cartridge has no streams and VICE has no firmware file system.

Separate tools for each device would multiply the listing that an agent reads, and a program that works on one target could not be tried on another with the same calls. With one interface an agent meets operations that its target lacks, so the refusal has to name the backends that support them; otherwise the agent can only guess.

## Decision

- The same tools serve all three backends. There is no tool set per device.
- Every operation declares the backends on which it runs (`operationPlatforms`). A backend that nobody has tested is not listed.
- An operation that does not run on the active backend is refused, and the answer names the backends that support it. The server does not switch the backend to serve it.
- A call with several steps stays on the backend on which it began. Two operations are made to run on several backends in one call: `c64_program cross_platform_greeting` and the preset playback of `c64_sound` with `platforms`. They switch to each backend in turn.

## Consequences

- A feature for one device needs a declaration and a refusal for the others.
- Device limits are stated and not hidden behind an emulation.

## How it is checked

`test/unsupportedBackendMessage.test.mjs`, `test/backendCapabilities.test.mjs` and `test/platformRegistry.test.mjs`. Whether a listed backend was tested depends on review and the hardware run.

## Links

- [src/platform.ts](../../src/platform.ts)
- [src/tools/types.ts](../../src/tools/types.ts)
- [src/tasks/resources.ts](../../src/tasks/resources.ts)
- [test/unsupportedBackendMessage.test.mjs](../../test/unsupportedBackendMessage.test.mjs)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
