# 0009. A result never reports more than what happened

Date: 2026-12-31

Topic: Tools

Status: Accepted

## Context

An agent acts on a result without looking at the machine. CONTRIBUTING.md states the rule ("Truthful results") without a reason. The reason is not documented.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- Partial work is not reported as success. Losses, approximations, skipped items and warnings are in the result.
- A request that cannot be met in full is refused or marked. It is not shortened without notice.
- An unclear input, such as a number with a leading zero or a bare hexadecimal address, is refused with the correct form. The server does not guess.
- An error names the argument and the fix.

## Consequences

- Some calls fail that a more lenient server would accept.
- An operation that changes several things reports each part.

## How it is checked

`test/configBatchPartial.test.mjs`, `test/snapshotSafety.test.mjs`, `test/numericText.test.mjs` and `test/validationErrorDetails.test.mjs` cover single operations. No test covers the rule for every operation; the rest depends on review.

## Links

- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [src/tools/errors.ts](../../src/tools/errors.ts)
- [src/c64Client.ts](../../src/c64Client.ts)
- [test/configBatchPartial.test.mjs](../../test/configBatchPartial.test.mjs)
- [test/snapshotSafety.test.mjs](../../test/snapshotSafety.test.mjs)
