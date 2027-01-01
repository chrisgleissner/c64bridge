# 0012. Tools use host files only in allowed folders and keep existing files

Date: 2026-12-31

Topic: Safety

Status: Accepted

## Context

Tool arguments come from a model and can name any path of the computer. A wrong or misled call could read private files, or overwrite work that exists nowhere else. The agent often does not notice such a loss, and the server cannot undo it. Since 1.9.0 existing files are kept.

## Decision

- Every host path passes `resolveHostPath`. Allowed are the working directory, `~/.c64bridge`, the state directory and the temporary directory. `C64BRIDGE_ALLOWED_DIRS` adds folders, and only its value `*` lifts the limit. There is no second list.
- Symbolic links are resolved. The configuration and state files of the server are refused, and so are hidden folders unless `C64BRIDGE_ALLOW_HIDDEN_PATHS=1`.
- An existing file is replaced only with `overwrite: true`. A file that a call reads is not replaced by it, except for the documented edits in place.

## Consequences

- A new operation that writes files uses `src/hostPaths.ts` and `src/tools/hostOutput.ts`.

## How it is checked

`test/hostPaths.test.mjs`, `test/hostPathsTools.test.mjs`, `test/hostOutput.test.mjs` and `test/hostInputProtected.test.mjs`. A new operation that writes past these functions is not noticed; this depends on review.

## Links

- [src/hostPaths.ts](../../src/hostPaths.ts)
- [src/tools/hostOutput.ts](../../src/tools/hostOutput.ts)
- [test/hostPaths.test.mjs](../../test/hostPaths.test.mjs)
- [doc/hardening-behavior.md](../../doc/hardening-behavior.md)
