# 0011. Every operation declares its effect, and one place enforces the access mode

Date: 2026-12-31

Topic: Safety

Status: Accepted

## Context

`C64BRIDGE_ACCESS` limits what a client can do: `full`, `no-destructive` or `read-only`. Clients treat MCP annotations as untrusted hints, so safety cannot rely on them (CONTRIBUTING.md).

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- Every operation declares `read`, `write` or `destructive`. `destructive` survives a reset or interrupts availability, for example a flash save, a power-off or a file on device storage.
- The registry checks the mode before it calls a handler. Batch commands and background tasks pass the same check.
- An unknown mode counts as `read-only`. A tool without operations and without a declared effect counts as `destructive`.
- Annotations are derived from the effect.
- The default is `full`.

## Consequences

- An effect that depends on the arguments is computed for each call.
- An error in a declaration is a safety defect.

## How it is checked

`test/accessMode.test.mjs`: every operation has an effect, each mode blocks exactly its operations, and a blocked call does not reach the device. Whether the declared effect is the right one depends on review.

## Links

- [src/tools/access.ts](../../src/tools/access.ts)
- [src/tools/registry/index.ts](../../src/tools/registry/index.ts)
- [test/accessMode.test.mjs](../../test/accessMode.test.mjs)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
