# 0018. Runtime dependencies are few, and reusable engines are separate packages

Date: 2026-12-31

Topic: Package

Status: Accepted

## Context

Every user installs each runtime dependency (CONTRIBUTING.md). On the date of this record there are 13 and one optional one.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- The standard library of Node or an existing dependency is used first. A new package needs a reason in its issue.
- Music scores are handled by the package `sidsource`, and the 6502 assembler, disassembler and CPU by `6502-toolkit`. Their logic is not copied into this repository.
- An external program, such as 64tass, cc65 or VICE, is found on the computer and is not a dependency of the package.
- Unused dependencies are removed.

## Consequences

- A change to the music engine is made in `sidsource` and arrives with its next version.
- Files that are taken from `sidsource` are copied by a script and checked, not edited here.

## How it is checked

`test/scripts/packageDependencies.test.mjs` fails for an unused dependency, `test/sidsourceDataSync.test.mjs` for changed copies, and the interface test of [0022](0022-new-interface-element-needs-a-record.md) for a new dependency without a record. CI runs `npm audit`.

## Links

- [package.json](../../package.json)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [scripts/sync-sidsource-data.mjs](../../scripts/sync-sidsource-data.mjs)
- [src/project/toolchain.ts](../../src/project/toolchain.ts)
- [test/scripts/packageDependencies.test.mjs](../../test/scripts/packageDependencies.test.mjs)
