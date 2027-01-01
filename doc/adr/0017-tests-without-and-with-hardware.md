# 0017. The test suite needs no hardware, and device behaviour is also tested on the device

Date: 2026-12-31

Topic: Quality

Status: Accepted

## Context

Contributors and CI have no device. CONTRIBUTING.md gives the limit of the mocks: a mock is only as good as the knowledge of the firmware, so it cannot prove that a feature works on the machine.

Accepted on 2026-12-31 on the delegation of the maintainer, who did not name this record. After the open questions on the records, the maintainer wrote:

> "Answer any question like a principal engineer would"

## Decision

- The automated suite runs against mocks and, in CI, a real VICE. It passes on Bun and on Node.
- Every change of behaviour has a test that was seen to fail without the change. Tests call the production code.
- Tests do not touch the real home directory and do not measure wall-clock time for performance.
- A change that reaches the `c64u` or `u2` backend is also tested on that device, and the pull request holds the evidence.
- A test on a device restores the configuration and writes no flash, unless the change is about that.

## Consequences

- A contributor without a device says so before the work starts.

## How it is checked

CI runs the suite with coverage on each pull request. `test/hermeticState.test.mjs` guards the home directory, and `npm run hil` fails for an operation without a case. That a test failed first, and the run on a device, depend on review.

## Links

- [CONTRIBUTING.md](../../CONTRIBUTING.md)
- [AGENTS.md](../../AGENTS.md)
- [scripts/hil/README.md](../../scripts/hil/README.md)
- [test/setup/hermetic-state.mjs](../../test/setup/hermetic-state.mjs)
- [.github/workflows/build-and-test.yaml](../../.github/workflows/build-and-test.yaml)
- [scripts/run-tests.mjs](../../scripts/run-tests.mjs)
