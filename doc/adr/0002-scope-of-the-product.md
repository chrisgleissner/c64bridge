# 0002. C64 Bridge connects agents to C64 targets and leaves the design to them

Date: 2026-12-31

Topic: Direction

Status: Proposed

## Context

The README describes C64 Bridge as an MCP server that connects coding agents to VICE or to Ultimate hardware. Agents use it to control these machines and to create programs, music and graphics. Many related features would fit next to this, and each one adds to the tool listing and to the maintenance, so the limits of the product are written down. They are derived from the code and the documentation as they are.

## Decision

What C64 Bridge is:

- A local MCP server for agents that build, run, check and debug C64 programs, music and graphics on a C64 Ultimate, Ultimate 64, Ultimate II cartridge or VICE.
- A source of C64 facts that an agent reads when it needs them.

What it must not become:

- A framework that fixes how a program, game or song looks or runs. Examples and starters are optional.
- A copy of the command line of a tool that an agent can call itself. An external tool is integrated where the server adds a result, such as diagnostics with file and line or a build and run in one call.
- A music engine. Score formats, composition and conversion belong to the package `sidsource`.

## Consequences

- A request outside this scope needs a decision before code is written.
- Not met yet: the server ships a complete game (Starfall) as an example and starters in `c64_project`. They are optional, but an agent may copy their structure.

## How it is checked

No test enforces the scope. It depends on review.

## Links

- [README.md](../../README.md)
- [data/gamedev/tools.md](../../data/gamedev/tools.md)
- [src/project/toolchain.ts](../../src/project/toolchain.ts)
- [src/tools/sidsourceOperations.ts](../../src/tools/sidsourceOperations.ts)
- [examples/starfall/README.md](../../examples/starfall/README.md)
