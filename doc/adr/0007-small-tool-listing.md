# 0007. The tool listing stays small, and the rest is read on demand

Date: 2026-12-31

Topic: Tools

Status: Accepted

## Context

A client sends `tools/list` again with every request, so each byte is paid many times. In 1.9.0 the listing was cut to less than half.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- The whole `tools/list` stays below 36,000 bytes. A new operation adds at most 450 bytes; what a new tool adds besides its operations is at most 900 bytes.
- Names, descriptions and schemas of all tools together have at most 18,000 characters, and those of each of `c64_program`, `c64_memory`, `c64_debug` and `c64_graphics` at most 6,700.
- There are two texts: the registry holds every limit of an operation, and `src/tools/listingText.ts` holds the short text that a model needs to choose it and to avoid a wrong call or data loss.
- What the listing leaves out is in `c64://help/<tool>` and in the error of a wrong call.
- A description is shortened to fit. The recorded baseline is not raised to make room.

## Consequences

- A rare argument is accepted but not listed; the operation then ends with `...`.
- A new operation has two texts to maintain.

## How it is checked

`test/suites/mcpServerToolsSuite.mjs` against `test/fixtures/tools-list-operation-bytes.json`, `test/toolListingText.test.mjs` and `scripts/check-package-budget.mjs` in CI. A change of the baseline file or of a limit depends on review.

## Links

- [src/tools/listingText.ts](../../src/tools/listingText.ts)
- [test/helpers/toolsListBudget.mjs](../../test/helpers/toolsListBudget.mjs)
- [scripts/check-package-budget.mjs](../../scripts/check-package-budget.mjs)
- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [CHANGELOG.md](../../CHANGELOG.md)
